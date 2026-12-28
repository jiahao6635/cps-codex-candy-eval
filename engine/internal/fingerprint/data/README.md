# Dubias offline fingerprint detector

The Go scoring core, detector, metadata, challenge suite and conformance cases
come from [Ikaleio/dubias](https://github.com/Ikaleio/dubias/tree/faad7e4c3a79715b81864e075ca0a0aa17c3681a)
at revision `faad7e4c3a79715b81864e075ca0a0aa17c3681a` under the [MIT license](LICENSE).
The reference bank was built on 2026-12-27 at 08:59:18 UTC and includes 90 candidates.
The SHA-256 of `shared_detector.bin` is
`687a5804fc184ea7f714825363e85f2e4a94cd57f0d0d59c41dcc11ecf275512`.

The plugin samples 3 of the same 36 enrollment prompts without replacement.
The SDK ranks one or two valid answers without a probability and uses
transition-aware reranking and calibration for three valid answers. Candidate
probabilities are relative to this closed bank. They cannot establish the
identity of the responding model. The bank groups gpt-6-astra and gpt-6.1-sol
under one candidate. It includes separate gpt-6.2-sol, gpt-6.2-astra and
gpt-6.3-astra candidates.

The offline adapter, update script and conformance tests were adapted from
[haowang02/cpa-plugin-codex-candy-eval](https://github.com/haowang02/cpa-plugin-codex-candy-eval/tree/042c69b946d6a05345b3974617aac121426b3461)
under MIT. The CPS integration loads embedded data on demand without
contacting any external fingerprint service. Each scored report stores the
detector digest, build time and candidate count. Existing reports retain
their original values.

## Reproducing the vendored files

Run these commands from the plugin root with a local checkout of Dubias,
Git, jq and Go installed.

```sh
scripts/update-fingerprint.sh /path/to/dubias faad7e4c3a79715b81864e075ca0a0aa17c3681a
(cd engine && go test -race ./... && go vet ./...)
```

The script takes all inputs from one commit, keeps the six offline SDK
modules with an adjusted Go package name and generated header, and extracts
the bank metadata and non-strict conformance fixtures. The 12 current
cases check every candidate rank, score and probability with a numeric
tolerance of 1e-9. Four fixtures from the original 60-model release also
exercise the plugin's score API. The legacy checks compare leading candidates,
valid sample counts and decision types across calibrations.

On future updates, review the pinned metadata in `engine/detector_test.go`,
the SDK test case count in `analysis_test.go`, and the license notices.
Keep the detector, scoring code, fixtures and enrollment suite together.
