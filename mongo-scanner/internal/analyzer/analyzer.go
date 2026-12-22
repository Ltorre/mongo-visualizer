package analyzer

import (
	"sort"
	"strings"

	"go.mongodb.org/mongo-driver/bson"
	"go.mongodb.org/mongo-driver/bson/primitive"

	"mongo-scanner/internal/types"
)

// DocumentAnalyzer accumulates schema statistics without retaining documents.
// This allows exhaustive scans to process large collections with bounded
// memory usage.
type DocumentAnalyzer struct {
	fieldStats map[string]*fieldStat
	totalDocs  int
}

// NewDocumentAnalyzer creates an empty streaming analyzer.
func NewDocumentAnalyzer() *DocumentAnalyzer {
	return &DocumentAnalyzer{
		fieldStats: make(map[string]*fieldStat),
	}
}

// Add incorporates one document into the analysis.
func (a *DocumentAnalyzer) Add(doc bson.M) {
	extractFields(doc, "", a.fieldStats, map[string]bool{})
	a.totalDocs++
}

// Result returns the accumulated field statistics.
func (a *DocumentAnalyzer) Result() *types.CollectionAnalysis {
	if a.totalDocs == 0 {
		return &types.CollectionAnalysis{
			Fields:           []types.Field{},
			SchemaConfidence: 0,
		}
	}

	// Index direct children once: maps with dynamic keys can produce many paths.
	children := make(map[string][]string)
	for path := range a.fieldStats {
		if i := strings.LastIndex(path, "."); i >= 0 {
			children[path[:i]] = append(children[path[:i]], path)
		}
	}

	// Convert to Field slice
	fields := make([]types.Field, 0, len(a.fieldStats))
	var rareFields []string

	for path, stat := range a.fieldStats {
		// Skip nested paths (they'll be handled as nested_fields)
		if strings.Contains(path, ".") {
			continue
		}

		field := buildField(path, stat, a.fieldStats, children, a.totalDocs)
		fields = append(fields, field)

		if field.PresencePercent < 5.0 {
			rareFields = append(rareFields, path)
		}
	}

	// Sort fields alphabetically, but keep _id first
	sort.Slice(fields, func(i, j int) bool {
		if fields[i].Path == "_id" {
			return true
		}
		if fields[j].Path == "_id" {
			return false
		}
		return fields[i].Path < fields[j].Path
	})

	// Calculate schema confidence
	confidence := calculateSchemaConfidence(fields)

	return &types.CollectionAnalysis{
		Fields:           fields,
		SchemaConfidence: confidence,
		RareFields:       rareFields,
	}
}

// AnalyzeDocuments analyzes a slice of documents and returns field statistics.
func AnalyzeDocuments(docs []bson.M) *types.CollectionAnalysis {
	analyzer := NewDocumentAnalyzer()
	for _, doc := range docs {
		analyzer.Add(doc)
	}
	return analyzer.Result()
}

// fieldStat tracks statistics for a single field path
type fieldStat struct {
	occurrences int
	types       map[string]int
	isObject    bool
	isArray     bool
}

// record counts one value of a path. seen holds the paths already met in the current document.
func record(stats map[string]*fieldStat, seen map[string]bool, path, typeName string) *fieldStat {
	stat, exists := stats[path]
	if !exists {
		stat = &fieldStat{types: make(map[string]int)}
		stats[path] = stat
	}
	if !seen[path] {
		seen[path] = true
		stat.occurrences++
	}
	stat.types[typeName]++
	return stat
}

// extractFields recursively extracts all field paths from a document
func extractFields(doc bson.M, prefix string, stats map[string]*fieldStat, seen map[string]bool) {
	for key, value := range doc {
		path := key
		if prefix != "" {
			path = prefix + "." + key
		}

		stat := record(stats, seen, path, types.GetBSONTypeName(value))

		switch v := value.(type) {
		case bson.M:
			stat.isObject = true
			extractFields(v, path, stats, seen)
		case map[string]interface{}:
			stat.isObject = true
			extractFields(bson.M(v), path, stats, seen)
		// The driver decodes arrays as primitive.A, which does not match []interface{}.
		case primitive.A:
			stat.isArray = true
			analyzeArray(v, path, path+"[]", stats, seen)
		case []interface{}:
			stat.isArray = true
			analyzeArray(v, path, path+"[]", stats, seen)
		}
	}
}

// analyzeArray records item types under itemPath ("tags[]"). Fields of object items
// are stored under the array path itself, as in MongoDB dot notation ("emails.address").
func analyzeArray(arr []interface{}, path, itemPath string, stats map[string]*fieldStat, seen map[string]bool) {
	for _, item := range arr {
		record(stats, seen, itemPath, types.GetBSONTypeName(item))

		switch v := item.(type) {
		case bson.M:
			extractFields(v, path, stats, seen)
		case map[string]interface{}:
			extractFields(bson.M(v), path, stats, seen)
		case primitive.A:
			analyzeArray(v, path, itemPath+"[]", stats, seen)
		case []interface{}:
			analyzeArray(v, path, itemPath+"[]", stats, seen)
		}
	}
}

// buildField creates a Field struct from collected statistics
func buildField(path string, stat *fieldStat, allStats map[string]*fieldStat, children map[string][]string, totalDocs int) types.Field {
	// Calculate type frequencies
	typeFreqs := make([]types.TypeFrequency, 0, len(stat.types))
	totalOccurrences := 0
	for _, count := range stat.types {
		totalOccurrences += count
	}

	for typeName, count := range stat.types {
		freq := float64(count) / float64(totalOccurrences) * 100
		typeFreqs = append(typeFreqs, types.TypeFrequency{
			Type:             typeName,
			FrequencyPercent: round2(freq),
		})
	}

	// Sort types by frequency (descending)
	sort.Slice(typeFreqs, func(i, j int) bool {
		return typeFreqs[i].FrequencyPercent > typeFreqs[j].FrequencyPercent
	})

	// Infer type
	inferredType := inferType(typeFreqs)

	// Calculate presence percentage
	presencePercent := float64(stat.occurrences) / float64(totalDocs) * 100

	field := types.Field{
		Path:            path,
		Types:           typeFreqs,
		InferredType:    inferredType,
		PresencePercent: round2(presencePercent),
	}

	// Add nested fields for objects
	if stat.isObject || stat.isArray {
		field.NestedFields = getNestedFields(path, allStats, children, totalDocs)
	}

	return field
}

// getNestedFields builds the direct children of a path
func getNestedFields(parentPath string, allStats map[string]*fieldStat, children map[string][]string, totalDocs int) []types.Field {
	var nested []types.Field

	for _, path := range children[parentPath] {
		// The full path is needed to find the deeper levels.
		field := buildField(path, allStats[path], allStats, children, totalDocs)
		field.Path = strings.TrimPrefix(path, parentPath+".") // Use relative path
		nested = append(nested, field)
	}

	// Sort nested fields
	sort.Slice(nested, func(i, j int) bool {
		return nested[i].Path < nested[j].Path
	})

	return nested
}

// inferType determines the most likely type based on frequencies
func inferType(typeFreqs []types.TypeFrequency) string {
	if len(typeFreqs) == 0 {
		return "unknown"
	}

	// If the top type is > 75%, use it
	if typeFreqs[0].FrequencyPercent > 75 {
		return typeFreqs[0].Type
	}

	// Otherwise mark as mixed
	return "mixed"
}

// calculateSchemaConfidence calculates overall schema consistency
func calculateSchemaConfidence(fields []types.Field) float64 {
	if len(fields) == 0 {
		return 0
	}

	totalConfidence := 0.0
	for _, field := range fields {
		if len(field.Types) > 0 {
			// Confidence is based on how dominant the main type is
			topTypeFreq := field.Types[0].FrequencyPercent
			fieldConfidence := topTypeFreq / 100.0

			// Also factor in presence
			presenceWeight := field.PresencePercent / 100.0

			totalConfidence += fieldConfidence * presenceWeight
		}
	}

	return round2(totalConfidence / float64(len(fields)) * 100)
}

// round2 rounds a float to 2 decimal places
func round2(f float64) float64 {
	return float64(int(f*100+0.5)) / 100
}

// DetectFieldTypes analyzes an array of values and returns type frequencies
func DetectFieldTypes(values []interface{}) []types.TypeFrequency {
	if len(values) == 0 {
		return nil
	}

	typeCounts := make(map[string]int)
	for _, val := range values {
		typeName := types.GetBSONTypeName(val)
		typeCounts[typeName]++
	}

	typeFreqs := make([]types.TypeFrequency, 0, len(typeCounts))
	total := len(values)

	for typeName, count := range typeCounts {
		typeFreqs = append(typeFreqs, types.TypeFrequency{
			Type:             typeName,
			FrequencyPercent: round2(float64(count) / float64(total) * 100),
		})
	}

	sort.Slice(typeFreqs, func(i, j int) bool {
		return typeFreqs[i].FrequencyPercent > typeFreqs[j].FrequencyPercent
	})

	return typeFreqs
}

// InferType infers the primary type from type frequencies
func InferType(frequencies []types.TypeFrequency) string {
	return inferType(frequencies)
}
