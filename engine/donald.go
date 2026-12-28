package main

import (
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"regexp"
	"strings"
)

const svgNS = "http://www.w3.org/2000/svg"

var (
	htmlDrawing = regexp.MustCompile(`(?is)^(?:<!doctype\s+html\s*>\s*)?<html\b[^>]*>.*?(<svg\b.*</svg\s*>).*</html\s*>$`)
	pathData    = regexp.MustCompile(`^[Mm][MmZzLlHhVvCcSsQqTtAa0-9eE.,+\s-]+$`)
	pathNumber  = regexp.MustCompile(`[+-]?(?:[0-9]+\.?[0-9]*|\.[0-9]+)(?:[eE][+-]?[0-9]+)?`)
)

// Only serialize static SVG geometry into the downloadable document. Neither
// the model's HTML wrapper nor its raw answer is safe to open as a local file.
func donaldReport(answer string) (map[string]any, error) {
	code := extractCode(answer)
	if len(code) > 256<<10 {
		return nil, errors.New("HTML 超过 256 KiB")
	}
	parts := htmlDrawing.FindStringSubmatch(code)
	if parts == nil {
		return nil, errors.New("需要一份含内嵌 SVG 的完整 HTML")
	}
	dec := xml.NewDecoder(strings.NewReader(parts[1]))
	var file strings.Builder
	file.WriteString(`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>唐老鸭 · 黑白线稿</title></head><body>`)
	enc := xml.NewEncoder(&file)
	depth, strokes := 0, 0
	rootSeen := false
	for {
		tok, err := dec.Token()
		if err == io.EOF {
			break
		}
		if err != nil {
			return nil, errors.New("SVG 格式错误")
		}
		switch t := tok.(type) {
		case xml.StartElement:
			tag := t.Name.Local
			if (t.Name.Space != "" && t.Name.Space != svgNS) || depth > 32 {
				return nil, errors.New("SVG 命名空间无效或嵌套过深")
			}
			if depth > 0 && (tag == "title" || tag == "desc") {
				if err := dec.Skip(); err != nil {
					return nil, errors.New("SVG 格式错误")
				}
				continue
			}
			if depth == 0 {
				if tag != "svg" || rootSeen {
					return nil, errors.New("HTML 中只能包含一个 SVG")
				}
				rootSeen = true
			} else if tag != "path" && tag != "g" {
				return nil, errors.New("SVG 只能用 path 作画和 g 分组")
			}
			t.Name.Space = ""
			n, err := drawingAttrs(&t)
			if err != nil {
				return nil, err
			}
			strokes += n
			depth++
			tok = t
		case xml.EndElement:
			t.Name.Space = ""
			tok = t
			depth--
		case xml.Comment:
			continue
		case xml.CharData:
			if len(strings.TrimSpace(string(t))) != 0 {
				return nil, errors.New("线稿中不能包含文字")
			}
			continue
		default:
			return nil, errors.New("不支持的 SVG 内容")
		}
		if err := enc.EncodeToken(tok); err != nil {
			return nil, err
		}
	}
	if strokes == 0 {
		return nil, errors.New("SVG 缺少绘图路径")
	}
	if err := enc.Close(); err != nil {
		return nil, err
	}
	file.WriteString("</body></html>")
	// Keep an over-limit attempt visible for comparison; never truncate or redraw it.
	return map[string]any{"html": file.String(), "strokes": strokes, "over_limit": strokes > 10}, nil
}

func drawingAttrs(t *xml.StartElement) (int, error) {
	attrs := t.Attr
	t.Attr = nil
	if t.Name.Local == "svg" {
		t.Attr = append(t.Attr, xml.Attr{Name: xml.Name{Local: "xmlns"}, Value: svgNS})
	}
	strokes := 0
	seen := map[string]bool{}
	for _, a := range attrs {
		name := a.Name.Local
		if a.Name.Space != "" || seen[name] {
			return 0, errors.New("SVG 属性重复或带有命名空间")
		}
		seen[name] = true
		switch name {
		case "xmlns", "id", "version", "role", "aria-label", "aria-hidden":
			continue
		case "d":
			d := strings.TrimSpace(a.Value)
			if t.Name.Local != "path" || !pathData.MatchString(d) || len(pathNumber.FindAllStringIndex(d, 3)) < 3 {
				return 0, errors.New("SVG 路径数据无效")
			}
			strokes = strings.Count(d, "M") + strings.Count(d, "m")
		case "fill", "stroke":
			switch strings.ToLower(strings.ReplaceAll(strings.TrimSpace(a.Value), " ", "")) {
			case "none", "black", "white", "#000", "#000000", "#fff", "#ffffff", "rgb(0,0,0)", "rgb(255,255,255)":
			default:
				return 0, errors.New("只允许黑白线稿")
			}
		case "viewBox", "width", "height", "preserveAspectRatio", "transform",
			"stroke-width", "stroke-linecap", "stroke-linejoin", "stroke-miterlimit", "fill-rule":
		default:
			return 0, fmt.Errorf("不支持的 SVG 属性 %s，请使用静态黑白路径", name)
		}
		t.Attr = append(t.Attr, a)
	}
	if t.Name.Local == "path" && strokes == 0 {
		return 0, errors.New("path 缺少落笔命令")
	}
	return strokes, nil
}
