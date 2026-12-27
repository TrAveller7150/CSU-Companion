"""One local OCR request. Read the image from a pipe, never a file or command argument."""
import io
import json
import sys
from contextlib import redirect_stdout


def recognize(raw):
    try:
        from PIL import Image
        with Image.open(io.BytesIO(raw), formats=("JPEG", "PNG")) as image:
            if image.width * image.height > 16000000:
                return {"error": "payload_too_large"}
            image.verify()
        from rapidocr_onnxruntime import RapidOCR
        engine = RapidOCR(intra_op_num_threads=3, inter_op_num_threads=1)
        rows, _ = engine(raw)
        text = "\n".join(row[1] for row in rows or []).strip()
        return {"text": text} if text else {"error": "empty_text"}
    except ImportError:
        return {"error": "ocr_unavailable"}
    except Exception:
        return {"error": "ocr_failed"}


if __name__ == "__main__":
    with redirect_stdout(sys.stderr):
        result = recognize(sys.stdin.buffer.read())
    print(json.dumps(result))
