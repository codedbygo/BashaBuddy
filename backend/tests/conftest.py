import os
import tempfile

# Tests never write to the real analytics database.
os.environ["ANALYTICS_DB"] = os.path.join(tempfile.mkdtemp(), "analytics.db")

# Tests never call the real AI services (free daily quotas); load_dotenv does not override these empty values.
for _key in ("GROQ_API_KEY", "OPENROUTER_API_KEY", "NVIDIA_API_KEY", "OPENAI_API_KEY", "ANTHROPIC_API_KEY"):
    os.environ[_key] = ""
