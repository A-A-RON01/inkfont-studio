"""Run InkFont Studio:  uvicorn server:app --host 0.0.0.0 --port 8000

Or simply:  python server.py
"""
from fontstudio.app import app  # re-export for `uvicorn server:app`

if __name__ == "__main__":
    import uvicorn

    uvicorn.run("fontstudio.app:app", host="0.0.0.0", port=8000, reload=False)
