package main

import (
	"bufio"
	"encoding/json"
	"errors"
	"os"
	"regexp"
	"slices"
	"strings"

	"cps-codex-candy-eval/engine/internal/fingerprint"
)

func mustDecode[T any](raw []byte) T {
	var v T
	if err := json.Unmarshal(raw, &v); err != nil {
		panic(err)
	}
	return v
}

type Job struct {
	Prompt       string `json:"prompt"`
	Instructions string `json:"instructions"`
	Expected     int    `json:"expected_count"`
}
type Input struct {
	Op      string   `json:"op"`
	Kind    string   `json:"kind"`
	Variant string   `json:"variant"`
	Account string   `json:"account"`
	Model   string   `json:"model"`
	Effort  string   `json:"effort"`
	Job     Job      `json:"job"`
	Jobs    []Job    `json:"jobs"`
	Answers []string `json:"answers"`
}

var candyAnswer = regexp.MustCompile(`(^|[^0-9])21([^0-9]|$)`)
var codeBlock = regexp.MustCompile("(?s)```[ \\t]*(?:html|svg)?[^\\n]*\\n(.*?)\\n[ \\t]*```")

func extractCode(answer string) string {
	for _, block := range codeBlock.FindAllStringSubmatch(answer, -1) {
		if code := strings.TrimSpace(block[1]); strings.HasPrefix(code, "<") {
			return code
		}
	}
	if text := strings.TrimSpace(answer); strings.HasPrefix(text, "<") {
		return text
	}
	return ""
}
func handle(q Input) (any, error) {
	switch q.Op {
	case "prepare":
		switch q.Kind {
		case "audio":
			return []Job{{Prompt: "Is an audio input attached to this message, even if silent? Reply AUDIO if attached, otherwise NONE."}}, nil
		case "top_p":
			return []Job{{Prompt: "Reply with just the word OK."}}, nil
		case "candy":
			return []Job{{Prompt: candyPrompt}}, nil
		case "donald":
			return []Job{{Prompt: donaldPrompt}}, nil
		case "pelican":
			for _, v := range pelicanVariants {
				if v.ID == q.Variant {
					return []Job{{Prompt: v.Prompt}}, nil
				}
			}
		case "fingerprint":
			challenges := fingerprint.Challenges()
			jobs := make([]Job, len(challenges))
			for i, challenge := range challenges {
				jobs[i] = Job{Prompt: challenge.Prompt, Instructions: challenge.Instructions, Expected: challenge.ExpectedCount}
			}
			return jobs, nil
		}
		return nil, errors.New("未知测试或绘图版本")
	case "request":
		if q.Kind == "audio" || q.Kind == "top_p" {
			return probeRequest(q), nil
		}
		if q.Effort == "none" {
			q.Effort = ""
		}
		body, _ := codexTurn(q.Account, q.Model, q.Effort, q.Job.Instructions, q.Job.Prompt)
		if q.Kind == "donald" {
			body.ToolChoice = "none"
			body.Input = slices.DeleteFunc(body.Input, func(item codexItem) bool {
				return item.Type == "additional_tools"
			})
		}
		// CPS supplies transport identity and headers; the captured context is only a request fixture.
		return body, nil
	case "score":
		if len(q.Answers) == 0 || len(q.Answers) != len(q.Jobs) {
			return nil, errors.New("样本数量不匹配")
		}
		switch q.Kind {
		case "candy":
			return map[string]any{"correct": candyAnswer.MatchString(q.Answers[0]), "rule": "standalone-21"}, nil
		case "donald":
			return donaldReport(q.Answers[0])
		case "pelican":
			code := extractCode(q.Answers[0])
			if code == "" {
				return nil, errors.New("绘图回答缺少 HTML/SVG")
			}
			if len(code) > pelicanMaxCode {
				return nil, errors.New("绘图代码超过 256 KiB")
			}
			return map[string]any{"html": code}, nil
		case "fingerprint":
			replies := make([]fingerprint.Reply, len(q.Answers))
			for i, text := range q.Answers {
				replies[i] = fingerprint.Prepare(text, q.Jobs[i].Expected)
			}
			attr, err := fingerprint.Analyze(replies)
			if err == nil && attr == nil {
				return nil, errors.New("未采集到有效数字序列")
			}
			return map[string]any{
				"attribution": attr, "detector_revision": fingerprint.Revision(),
				"detector_built_at": fingerprint.BuiltAt(), "detector_candidates": fingerprint.CandidateCount(),
			}, err
		}
	}
	return nil, errors.New("未知引擎操作")
}

func main() {
	scanner := bufio.NewScanner(os.Stdin)
	scanner.Buffer(make([]byte, 4096), 2<<20)
	out := json.NewEncoder(os.Stdout)
	for scanner.Scan() {
		var q Input
		err := json.Unmarshal(scanner.Bytes(), &q)
		var data any
		if err == nil {
			data, err = handle(q)
		}
		if err != nil {
			_ = out.Encode(map[string]any{"ok": false, "error": err.Error()})
		} else {
			_ = out.Encode(map[string]any{"ok": true, "data": data})
		}
	}
	if scanner.Err() != nil {
		os.Exit(1)
	}
}
