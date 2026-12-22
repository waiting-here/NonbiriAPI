package contract

// RequestRejection contains fixed field names or numeric positions and locally authored reasons.
// Never construct it from a request value, arbitrary field name or upstream text.
type RequestRejection struct {
	Stage  string
	Field  string
	Reason string
	// UnsupportedSampling is set only by a compiler branch that cannot express
	// these controls. Range, syntax and combination errors leave it empty.
	UnsupportedSampling SamplingMask `json:"-"`
}

func (r *RequestRejection) Error() string {
	return r.Stage + ": " + r.Field + ": " + r.Reason
}
