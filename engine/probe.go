package main

import (
	"bytes"
	"encoding/base64"
	"encoding/binary"
)

// 10 ms of generated silence, 8 kHz mono unsigned PCM. No microphone,
// external file, account data or network access is needed for this sample.
func silentWAV() string {
	const rate = 8000
	const samples = rate / 100
	header := make([]byte, 44)
	copy(header, "RIFF")
	binary.LittleEndian.PutUint32(header[4:], 36+samples)
	copy(header[8:], "WAVEfmt ")
	binary.LittleEndian.PutUint32(header[16:], 16)
	binary.LittleEndian.PutUint16(header[20:], 1) // PCM
	binary.LittleEndian.PutUint16(header[22:], 1) // mono
	binary.LittleEndian.PutUint32(header[24:], rate)
	binary.LittleEndian.PutUint32(header[28:], rate)
	binary.LittleEndian.PutUint16(header[32:], 1)
	binary.LittleEndian.PutUint16(header[34:], 8)
	copy(header[36:], "data")
	binary.LittleEndian.PutUint32(header[40:], samples)
	wav := append(header, bytes.Repeat([]byte{128}, samples)...)
	return "data:audio/wav;base64," + base64.StdEncoding.EncodeToString(wav)
}

// These are standalone Responses probes, not full Codex tool-use turns.
// Omitting top_p is intentional: its observed default is the measurement.
func probeRequest(q Input) map[string]any {
	body := map[string]any{"model": q.Model, "stream": true, "store": false}
	var content []map[string]string
	if q.Kind == "audio" {
		body["instructions"] = "Reply with a single word."
		content = append(content, map[string]string{"type": "input_audio", "audio_url": silentWAV()})
	} else {
		body["reasoning"] = map[string]string{"effort": "low"}
	}
	content = append(content, map[string]string{"type": "input_text", "text": q.Job.Prompt})
	body["input"] = []map[string]any{{"role": "user", "content": content}}
	return body
}
