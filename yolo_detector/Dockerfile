FROM python:3.12-slim

# OpenCV runtime libraries (ultralytics pulls in the full opencv-python build).
RUN apt-get update \
 && apt-get install -y --no-install-recommends libgl1 libglib2.0-0 \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# CPU-only PyTorch first: the default wheels bundle CUDA and are several GB larger.
COPY requirements.txt .
# torchvision must come from the same index, or ultralytics pulls a mismatched one from PyPI.
RUN pip install --no-cache-dir torch==2.15.0 torchvision --index-url https://download.pytorch.org/whl/cpu \
 && pip install --no-cache-dir -r requirements.txt

COPY webcam.py .
COPY weights/ weights/

ENV PYTHONUNBUFFERED=1
ENTRYPOINT ["python", "webcam.py", "--headless"]
