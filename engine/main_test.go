package main

import (
	"strings"
	"testing"
)

func TestCandyAndPelican(t *testing.T) {
	for _, tc := range []struct {
		answer  string
		correct bool
	}{{"答案 21。", true}, {"最少取出21颗", true}, {"最少取出**21**个", true}, {"21颗", true}, {"需要取出 21 颗糖果", true}, {"2 1", false}, {"121", false}, {"210", false}, {"20", false}} {
		v, err := handle(Input{Op: "score", Kind: "candy", Jobs: []Job{{}}, Answers: []string{tc.answer}})
		if err != nil || v.(map[string]any)["correct"] != tc.correct {
			t.Fatal(tc, v, err)
		}
	}
	if extractCode("```svg\n<svg/>\n```") != "<svg/>" {
		t.Fatal("missing SVG")
	}
}

func TestPelicanCodeLimit(t *testing.T) {
	code := "<svg>" + strings.Repeat(" ", pelicanMaxCode-11) + "</svg>"
	for _, tc := range []struct{ answer, want string }{
		{"no code", "绘图回答缺少 HTML/SVG"},
		{code, ""},
		{strings.Replace(code, " ", "图", 1), "绘图代码超过 256 KiB"},
	} {
		v, err := handle(Input{Op: "score", Kind: "pelican", Jobs: []Job{{}}, Answers: []string{tc.answer}})
		if tc.want == "" {
			if err != nil || v.(map[string]any)["html"] != code {
				t.Fatalf("valid drawing at limit: %v", err)
			}
		} else if err == nil || err.Error() != tc.want {
			t.Fatalf("want %q, got %v", tc.want, err)
		}
	}
}
func TestPrepareAndCodexContext(t *testing.T) {
	v, err := handle(Input{Op: "prepare", Kind: "fingerprint"})
	if err != nil {
		t.Fatal(err)
	}
	jobs := v.([]Job)
	if len(jobs) != 3 {
		t.Fatal(len(jobs))
	}
	seen := map[string]bool{}
	for _, j := range jobs {
		if j.Expected < 80 || seen[j.Prompt] {
			t.Fatal(j)
		}
		seen[j.Prompt] = true
	}
	r, _ := codexTurn("account", "test-model", "low", "extra instructions", "question")
	if r.Model != "test-model" || !r.Stream || len(r.Input) < 6 {
		t.Fatal("incomplete request")
	}
	raw := string(codexContextJSON)
	if !strings.Contains(raw, "base_instructions") {
		t.Fatal("context missing")
	}
}
