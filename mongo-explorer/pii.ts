import { FlatField } from './fields';

export type PiiCategory =
  | 'Identity'
  | 'Contact'
  | 'Address'
  | 'Government ID'
  | 'Financial'
  | 'Credentials'
  | 'Documents'
  | 'Free text'
  | 'Network'
  | 'From rules file';

export interface PiiMatch {
  category: PiiCategory;
  /** "high" is pre-selected, "review" needs a human decision. */
  confidence: 'high' | 'review';
  /** Suggested anonymization strategy, using the names of pii-rules.yaml. */
  strategy: string | null;
}

export const STRATEGIES = [
  'redacted_text',
  'fixed_first_name',
  'fixed_last_name',
  'fixed_email',
  'fixed_emails',
  'fixed_city',
  'fixed_address_line1',
  'fixed_address_line2',
  'fixed_address_postal_code',
  'fixed_location_postal_code',
  'fixed_street_number',
  'fixed_street_name',
  'fixed_department',
  'fixed_region',
  'fixed_country_code',
  'fixed_coordinates',
  'fixed_picture_url',
  'fixed_siret',
  'empty_array',
  'now',
];

const match = (category: PiiCategory, strategy: string | null, confidence: PiiMatch['confidence'] = 'high'): PiiMatch => ({
  category,
  strategy,
  confidence,
});

/** Heuristic on field names only: the scan holds no values. */
export const detectPii = ({ field, path, name }: FlatField): PiiMatch | null => {
  // Flags such as "hasIBAN" or "emailVerified" carry no personal value.
  if (field.inferred_type === 'boolean') return null;
  // For objects, the children are what gets reported. Arrays stay, to be handled as a whole.
  if (field.nested_fields?.length && !field.types.some((t) => t.type === 'array')) return null;

  const n = name.toLowerCase().replace(/[_\-\s]/g, '');
  const parents = path.toLowerCase().split('.').slice(0, -1).join('.');
  const inAddress = /address|location/.test(parents);

  if (/(password|bcrypt|secret)$/.test(n) || /tokens?$/.test(n) || n === 'endpointarn') return match('Credentials', null);
  if (/(socialsecurity(number)?|nationalnumber|passport(number)?|^ssn|^nir)$/.test(n)) return match('Government ID', null);
  if (/^(iban|bic)$|accountholdername|iban$/.test(n)) return match('Financial', null);
  if (/^(stripecustomerid|siret|last4)$/.test(n)) return match('Financial', n === 'siret' ? 'fixed_siret' : null, 'review');
  if (/firstname$/.test(n)) return match('Identity', 'fixed_first_name');
  if (/(lastname|maidenname)$/.test(n)) return match('Identity', 'fixed_last_name');
  if (/^(fullname|middlename|username|nickname)$/.test(n)) return match('Identity', 'redacted_text');
  if (/(birthdate|dateofbirth|birthday)$/.test(n)) return match('Identity', null);
  if (/^(cityofbirth|birthplace|placeofbirth)$/.test(n)) return match('Identity', 'fixed_city');
  if (/^(gender|nationality|nationalitylabel|countryofbirth)$/.test(n)) return match('Identity', null);
  // "emails.address" is an email address, not a postal one.
  if (n === 'address' && /mails?$/.test(parents)) return match('Contact', 'fixed_email');
  if (/e?mails?$/.test(n) && !/^(has|is|send|nb|num)/.test(n)) {
    return match('Contact', n.endsWith('s') ? 'fixed_emails' : 'fixed_email');
  }
  if (/(phone|phonenumber|mobilephone|mobilenumber)$/.test(n)) return match('Contact', null);
  if (n === 'phonecountrycode') return match('Contact', null, 'review');
  if (/^(address|addressline1|line1|firstline|billingaddress|locationaddress)$/.test(n)) {
    return match('Address', 'fixed_address_line1');
  }
  if (/^(addressline2|line2)$/.test(n)) return match('Address', 'fixed_address_line2');
  if (/^(zip|zipcode|postalcode)$/.test(n)) return match('Address', 'fixed_address_postal_code', inAddress ? 'high' : 'review');
  if (n === 'streetnumber') return match('Address', 'fixed_street_number');
  if (/^(coordinates|latitude|longitude)$/.test(n)) return match('Address', 'fixed_coordinates', inAddress ? 'high' : 'review');
  if (/^(city|addresscity)$/.test(n)) return match('Address', 'fixed_city', inAddress ? 'high' : 'review');
  if (/^(ip|ipaddress|useragent)$/.test(n)) return match('Network', null);
  if (/^(pictureurl|picture|avatar|avatarurl|photo|photourl|signature)$/.test(n)) {
    return match('Documents', n.startsWith('picture') ? 'fixed_picture_url' : null);
  }
  if (/url/.test(n) && /(^|\.)(cv|document|signature)($|\.)/.test(parents)) return match('Documents', null, 'review');
  if (/^(bio|comment|comments|motivation|justification|selectioncomment)$/.test(n)) {
    return match('Free text', 'redacted_text', 'review');
  }
  // "name" alone is often a company or object label.
  if (n === 'name') return match('Identity', 'redacted_text', 'review');
  return null;
};
