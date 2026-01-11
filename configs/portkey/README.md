# Portkey Configuration for Benchmark

Portkey uses header-based routing rather than configuration files.
Each request specifies the provider and custom host via headers.

## Required Headers

| Header | Value | Description |
|--------|-------|-------------|
| `x-portkey-provider` | `openai` | The provider type |
| `x-portkey-custom-host` | `http://host.docker.internal:8100/v1` | VidaiMock endpoint |
| `Authorization` | `Bearer mock-key` | API key (passed to backend) |

## Test Command

```bash
# Test via Portkey -> VidaiMock
curl -X POST http://localhost:8787/v1/chat/completions \
  -H "Content-Type: application/json" \
  -H "x-portkey-provider: openai" \
  -H "x-portkey-custom-host: http://host.docker.internal:8100/v1" \
  -H "Authorization: Bearer mock-key" \
  -d '{
    "model": "gpt-4",
    "messages": [{"role": "user", "content": "Hello!"}],
    "max_tokens": 50
  }'
```

## Notes

- Portkey uses standard `/v1/chat/completions` path (like OpenAI)
- Provider routing is done via headers, not URL path
- Web UI available at http://localhost:8787/public/
- No configuration file needed - everything is per-request
