package analyzer

import (
	"testing"

	"go.mongodb.org/mongo-driver/bson"

	"mongo-scanner/internal/types"
)

// decode round-trips through BSON so that values have the types the driver returns.
func decode(t *testing.T, docs ...bson.M) []bson.M {
	t.Helper()
	out := make([]bson.M, len(docs))
	for i, doc := range docs {
		data, err := bson.Marshal(doc)
		if err != nil {
			t.Fatal(err)
		}
		if err := bson.Unmarshal(data, &out[i]); err != nil {
			t.Fatal(err)
		}
	}
	return out
}

func find(fields []types.Field, path ...string) *types.Field {
	for i := range fields {
		if fields[i].Path != path[0] {
			continue
		}
		if len(path) == 1 {
			return &fields[i]
		}
		return find(fields[i].NestedFields, path[1:]...)
	}
	return nil
}

func TestArraysOfObjects(t *testing.T) {
	docs := decode(t,
		bson.M{
			"emails":  bson.A{bson.M{"address": "a@example.test"}, bson.M{"address": "b@example.test", "verified": true}},
			"profile": bson.M{"jobs": bson.A{bson.M{"boss": bson.M{"firstName": "A"}}}},
			"matrix":  bson.A{bson.A{bson.M{"iban": "x"}}},
			"tags":    bson.A{"one", "two", "three"},
		},
		bson.M{"emails": bson.A{}},
	)
	fields := AnalyzeDocuments(docs).Fields

	for _, tc := range []struct {
		path     []string
		presence float64
	}{
		{[]string{"emails"}, 100},
		{[]string{"emails", "address"}, 50},
		{[]string{"emails", "verified"}, 50},
		{[]string{"profile", "jobs", "boss", "firstName"}, 50},
		{[]string{"matrix", "iban"}, 50},
		{[]string{"tags[]"}, 50},
	} {
		field := find(fields, tc.path...)
		if field == nil {
			t.Errorf("%v: not found", tc.path)
			continue
		}
		if field.PresencePercent != tc.presence {
			t.Errorf("%v: presence %v, want %v", tc.path, field.PresencePercent, tc.presence)
		}
	}

	if f := find(fields, "emails"); f != nil && f.InferredType != "array" {
		t.Errorf("emails: type %s, want array", f.InferredType)
	}
}
