FROM python:3.11-slim AS water
WORKDIR /opt/program
RUN pip install --no-cache-dir torch==2.8.0 --index-url https://download.pytorch.org/whl/cpu \
 && pip install --no-cache-dir numpy==2.2.6 Pillow==11.3.0
COPY inference.py .
EXPOSE 8080
ENTRYPOINT ["python", "inference.py"]
