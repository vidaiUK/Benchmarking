# Bifrost Configuration for Benchmark

Bifrost loads configuration from `/app/data/config.json` in the container.
The `configs/bifrost/` folder is mounted to `/app/data/`.

## Configuration

The `config.json` file configures OpenAI provider to route to VidaiMock:

```json
{
  "providers": {
    "openai": {
      "keys": [{
        "name": "vidaimock-key",
        "value": "mock-key",
        "models": ["gpt-4", "gpt-3.5-turbo"],
        "weight": 1.0
      }],
      "network_config": {
        "base_url": "http://host.docker.internal:8100/v1"
      }
    }
  },
  "config_store": {
    "enabled": true,
    "type": "sqlite",
    "config": {
      "path": "./config.db"
    }
  }
}
```

## Test Command

```bash
# Test via Bifrost -> VidaiMock
curl -X POST http://localhost:8080/openai/v1/chat/completions \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer mock-key" \
  -d '{
    "model": "gpt-4",
    "messages": [{"role": "user", "content": "Hello!"}],
    "max_tokens": 50
  }'
```

## Notes

- Bifrost uses `/openai/v1/chat/completions` path format (provider in URL)
- The `config_store` enables persistence and the web UI at http://localhost:8080
- On first startup, Bifrost bootstraps the SQLite DB from config.json
- Subsequent changes can be made via web UI or API
