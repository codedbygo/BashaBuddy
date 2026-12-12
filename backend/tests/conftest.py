import os
import tempfile

# Tests never write to the real analytics database.
os.environ["ANALYTICS_DB"] = os.path.join(tempfile.mkdtemp(), "analytics.db")
