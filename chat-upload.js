export function readFile(file, readAs, onProgress = () => {}) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error("Could not read " + file.name));
    reader.onabort = () => reject(new Error("Reading " + file.name + " was interrupted."));
    reader.onprogress = event => {
      if (event.lengthComputable) {
        onProgress(Math.round(event.loaded / event.total * 100));
      }
    };
    reader[readAs](file);
  });
}

export async function fileToBase64(file, onProgress) {
  const result = await readFile(file, "readAsDataURL", onProgress);
  return String(result).split(",")[1] || "";
}

export function sendChatRequest(body, endpoint, signal, onProgress) {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    const abort = () => request.abort();
    const cleanup = () => signal.removeEventListener("abort", abort);
    const fail = error => {
      cleanup();
      reject(error);
    };

    if (signal.aborted) {
      fail(new DOMException("Request was cancelled.", "AbortError"));
      return;
    }

    signal.addEventListener("abort", abort, { once: true });
    request.upload.addEventListener("progress", event => {
      if (event.lengthComputable) {
        onProgress(Math.round(event.loaded / event.total * 100));
      }
    });
    request.addEventListener("load", () => {
      cleanup();
      let data;
      try {
        data = JSON.parse(request.responseText);
      } catch {
        reject(new Error("Machokoto AI returned an unreadable response. Please try again."));
        return;
      }
      if (request.status < 200 || request.status >= 300) {
        reject(new Error(data?.error || "Request failed (" + request.status + ")"));
        return;
      }
      if (typeof data?.reply !== "string") {
        reject(new Error("Unexpected server response"));
        return;
      }
      resolve(data);
    });
    request.addEventListener("error", () => {
      fail(new Error("Could not connect to Machokoto AI. Check your internet connection and try again."));
    });
    request.addEventListener("abort", () => {
      fail(new DOMException("Request was cancelled.", "AbortError"));
    });
    request.addEventListener("timeout", () => {
      fail(new Error("The upload timed out. Check your connection and try again."));
    });
    request.open("POST", endpoint);
    request.timeout = 120000;
    request.setRequestHeader("Content-Type", "application/json");
    request.send(JSON.stringify(body));
  });
}
