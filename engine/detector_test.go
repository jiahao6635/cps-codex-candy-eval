package main

import (
	"encoding/json"
	"math"
	"os"
	"testing"

	"cps-codex-candy-eval/engine/internal/fingerprint"
)

// The old fixtures identify the same leading candidates and sample types.
// Never compare the old 60-model calibration with the new 90-model bank.
// Exact per-candidate parity is tested against the current SDK in internal/fingerprint.
func TestLegacyFingerprintSamples(t *testing.T) {
	raw, err := os.ReadFile("testdata/lm-detector-golden.json")
	if err != nil {
		t.Fatal(err)
	}
	var cases []struct {
		Outputs []struct {
			Text          string
			ExpectedCount int `json:"expected_count"`
		}
		Expected fingerprint.Attribution
	}
	if err = json.Unmarshal(raw, &cases); err != nil || len(cases) != 4 {
		t.Fatalf("invalid legacy samples: %v", err)
	}
	for i, tc := range cases {
		q := Input{Op: "score", Kind: "fingerprint"}
		for _, sample := range tc.Outputs {
			q.Answers = append(q.Answers, sample.Text)
			q.Jobs = append(q.Jobs, Job{Expected: sample.ExpectedCount})
		}
		value, err := handle(q)
		if err != nil {
			t.Fatal(err)
		}
		report := value.(map[string]any)
		if report["detector_revision"] != "sha256:687a5804fc184ea7f714825363e85f2e4a94cd57f0d0d59c41dcc11ecf275512" ||
			report["detector_built_at"] != "2026-12-27T08:59:18.383Z" || report["detector_candidates"] != 90 {
			t.Fatalf("unexpected detector metadata in sample %d", i)
		}
		got := report["attribution"].(*fingerprint.Attribution)
		want := tc.Expected
		if got.Decision != want.Decision || got.Prediction != want.Prediction || got.Used != want.Used ||
			got.FamilyPrediction != want.FamilyPrediction || (got.Probability == nil) != (want.Probability == nil) ||
			got.Sequence.ModelLike != want.Sequence.ModelLike {
			t.Fatalf("legacy sample %d: got %s / %s (%d valid)", i, got.Decision, got.Prediction, got.Used)
		}
		if got.Decision == "not_model" {
			if len(got.Results) != 0 {
				t.Fatal("non-model reply should not be ranked")
			}
			continue
		}
		if len(got.Results) != 90 {
			t.Fatalf("only %d candidates", len(got.Results))
		}
		total := 0.0
		for _, candidate := range got.Results {
			if got.Decision == "partial" {
				if candidate.Probability != nil {
					t.Fatal("partial scores must not include probabilities")
				}
			} else {
				total += *candidate.Probability
			}
		}
		if got.Decision != "partial" && math.Abs(total-1) > 1e-9 {
			t.Fatalf("invalid probability total %v", total)
		}
	}
}
