package main

import (
	"bytes"
	"encoding/base64"
	"encoding/binary"
	"strings"
	"testing"
)

func TestStandaloneProbes(t *testing.T) {
	for _, kind := range []string{"audio", "top_p"} {
		plan, err := handle(Input{Op: "prepare", Kind: kind})
		if err != nil || len(plan.([]Job)) != 1 {
			t.Fatalf("invalid plan: %v %v", plan, err)
		}
		q := Input{Op: "request", Kind: kind, Job: plan.([]Job)[0], Model: "selected-model", Effort: "high"}
		v, err := handle(q)
		if err != nil {
			t.Fatal(err)
		}
		body := v.(map[string]any)
		if body["model"] != q.Model || body["stream"] != true || body["store"] != false {
			t.Fatalf("wrong request: %v", body)
		}
		for _, key := range []string{"top_p", "tools", "client_metadata", "temperature"} {
			if _, ok := body[key]; ok {
				t.Fatalf("unexpected %s", key)
			}
		}
		content := body["input"].([]map[string]any)[0]["content"].([]map[string]string)
		if q.Job.Prompt == "" || content[len(content)-1]["text"] != q.Job.Prompt {
			t.Fatal("missing prompt")
		}
		if kind == "top_p" {
			if len(content) != 1 || body["reasoning"].(map[string]string)["effort"] != "low" {
				t.Fatal("invalid sampling probe")
			}
			continue
		}
		if len(content) != 2 || content[0]["type"] != "input_audio" || body["reasoning"] != nil {
			t.Fatal("invalid audio probe")
		}
		wav, err := base64.StdEncoding.DecodeString(strings.TrimPrefix(content[0]["audio_url"], "data:audio/wav;base64,"))
		if err != nil || len(wav) != 124 || string(wav[:4]) != "RIFF" || string(wav[8:16]) != "WAVEfmt " ||
			binary.LittleEndian.Uint32(wav[24:]) != 8000 || binary.LittleEndian.Uint32(wav[40:]) != 80 ||
			!bytes.Equal(wav[44:], bytes.Repeat([]byte{128}, 80)) {
			t.Fatalf("invalid silent WAV: %v", err)
		}
	}
}
