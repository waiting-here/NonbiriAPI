package gateway

import (
	"bytes"
	"encoding/json"

	"github.com/waiting-here/NonbiriAPI/internal/connector/openai"
)

// Embedding rows have their own numeric and dimensional bounds. Validate the
// original envelope (including duplicate names and unrelated array limits)
// with the ordinary parser after consuming the numeric matrix in place.
func readEmbeddingMatrix(raw []byte, request *openai.EmbeddingRequest) (object, [][]float64, error) {
	if int64(len(raw)) > openai.DefaultMaxEmbeddingResponseBytes || request.InputCount > openai.MaxEmbeddingBatch {
		return nil, nil, errResponse
	}
	dec := json.NewDecoder(bytes.NewReader(raw))
	if !readDelimiter(dec, '{') {
		return nil, nil, errResponse
	}
	for dec.More() {
		key, err := dec.Token()
		if err != nil {
			return nil, nil, errResponse
		}
		if key != "embeddings" {
			var skip json.RawMessage
			if dec.Decode(&skip) != nil {
				return nil, nil, errResponse
			}
			continue
		}
		start := dec.InputOffset()
		vectors, err := readNumericVectors(dec, request)
		if err != nil {
			return nil, nil, err
		}
		end := dec.InputOffset()
		envelope := make([]byte, 0, int64(len(raw))-(end-start)+3)
		envelope = append(envelope, raw[:start]...)
		envelope = append(envelope, ':', '[', ']')
		envelope = append(envelope, raw[end:]...)
		root, err := parseObject(envelope)
		return root, vectors, err
	}
	return nil, nil, errResponse
}

func readNumericVectors(dec *json.Decoder, request *openai.EmbeddingRequest) ([][]float64, error) {
	if !readDelimiter(dec, '[') {
		return nil, errResponse
	}
	vectors := make([][]float64, 0, request.InputCount)
	width := request.Dimensions
	for dec.More() {
		if len(vectors) == request.InputCount || !readDelimiter(dec, '[') {
			return nil, errResponse
		}
		var row []float64
		for dec.More() {
			if len(row) == 65536 || width > 0 && len(row) == width {
				return nil, errResponse
			}
			token, err := dec.Token()
			number, ok := token.(float64)
			if err != nil || !ok {
				return nil, errResponse
			}
			row = append(row, number)
		}
		if !readDelimiter(dec, ']') || len(row) == 0 || width > 0 && len(row) != width {
			return nil, errResponse
		}
		width = len(row)
		vectors = append(vectors, row)
	}
	if !readDelimiter(dec, ']') || len(vectors) != request.InputCount {
		return nil, errResponse
	}
	return vectors, nil
}

func readDelimiter(dec *json.Decoder, expected json.Delim) bool {
	token, err := dec.Token()
	return err == nil && token == expected
}
