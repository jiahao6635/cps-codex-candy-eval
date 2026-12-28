package main

import (
	"strings"
	"testing"
)

func TestDonaldTurn(t *testing.T) {
	v, err := handle(Input{Op: "prepare", Kind: "donald", Variant: "all-in-one"})
	if err != nil || len(v.([]Job)) != 1 {
		t.Fatal(v, err)
	}
	job := v.([]Job)[0]
	for _, rule := range []string{"唐老鸭", "黑白", "10 笔", "SVG", "HTML", "禁止调用任何工具", "禁止用 image"} {
		if !strings.Contains(job.Prompt, rule) {
			t.Fatalf("missing %s", rule)
		}
	}
	for _, kind := range []string{"donald", "pelican"} {
		v, err = handle(Input{Op: "request", Kind: kind, Model: "unit-test", Effort: "high", Job: job})
		if err != nil {
			t.Fatal(err)
		}
		r := v.(codexRequest)
		if r.Reasoning.Effort != "high" || r.Input[len(r.Input)-1].Content[0].Text != job.Prompt {
			t.Fatal("reasoning effort or prompt changed")
		}
		for _, item := range r.Input {
			if kind == "donald" && (r.ToolChoice != "none" || item.Type == "additional_tools" || len(item.Tools) != 0) {
				t.Fatal("drawing request offers tools")
			}
		}
		if kind == "pelican" && (r.ToolChoice != "auto" || len(r.Input[0].Tools) == 0) {
			t.Fatal("legacy context changed")
		}
	}
}

func TestDonaldHTML(t *testing.T) {
	const start = `<!DOCTYPE html><html><head><meta charset="utf-8"></head><body><svg viewBox="0 0 8 8" stroke="#000" fill="none">`
	const end = `</svg></body></html>`
	for _, n := range []int{1, 10, 11} {
		code := start + `<title>Demo</title><g stroke-linecap="round"><path d="M1 2H3` + strings.Repeat("m1 1l2 2", n-1) + `"/></g>` + end
		v, err := handle(Input{Op: "score", Kind: "donald", Jobs: []Job{{}}, Answers: []string{"```html\n" + code + "\n```"}})
		if err != nil {
			t.Fatal(err)
		}
		r := v.(map[string]any)
		if r["strokes"] != n || r["over_limit"] != (n > 10) || r["correct"] != nil {
			t.Fatal(r)
		}
		html := r["html"].(string)
		if !strings.Contains(html, `xmlns="http://www.w3.org/2000/svg"`) || !strings.HasSuffix(html, end) {
			t.Fatal(html)
		}
	}
	const path = `<path d="M1,1 2,3z" fill="white"/>`
	answer := strings.Replace(start, "<body>", `<body onload="bad()"><script>bad()</script>`, 1) + path + path + end
	r, err := donaldReport(answer)
	if err != nil || r["strokes"] != 2 || strings.Contains(r["html"].(string), "bad()") {
		t.Fatal(r, err)
	}
	for _, code := range []string{
		"", "<svg>" + path + "</svg>", start + end, start + path, start + "<path/>" + end,
		start + "<script>bad()</script>" + path + end, start + `<image href="bad"/>` + path + end,
		start + `<path d="M0 0L1 1" stroke="red"/>` + end,
		start + `<path d="M0 0L1 1" fill="url(bad)"/>` + end,
		start + `<path d="M0 0L1 1" onload="bad"/>` + end,
		start + `<use href="#p"/>` + path + end,
		start + path + `<animate attributeName="d"/>` + end,
		start + path + "</svg><svg>" + path + end,
	} {
		if _, err := donaldReport(code); err == nil {
			t.Fatalf("accepted invalid answer %q", code)
		}
	}
}
