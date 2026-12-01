// Package db owns the current SQLite schema and its validation.
package db

import _ "embed"

//go:embed generation_two.sql
var generationTwoSchema string
