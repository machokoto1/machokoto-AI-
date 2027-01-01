import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fileToBase64, readFile, sendChatRequest } from "../chat-upload.js";

class EventTargetMock {
  listeners = new Map();

  addEventListener(type, listener) {
    const listeners = this.listeners.get(type) || [];
    listeners.push(listener);
    this.listeners.set(type, listeners);
  }

  dispatch(type, event = {}) {
    for (const listener of this.listeners.get(type) || []) {
      listener({ type, ...event });
    }
  }
}

class FileReaderMock {
  readAsDataURL(file) {
    this.result = "data:" + file.type + ";base64," + file.data;
    this.onprogress({ lengthComputable: true, loaded: 2, total: 4 });
    this.onload();
  }

  readAsText(file) {
    this.result = file.textContent;
    this.onload();
  }
}

class XMLHttpRequestMock extends EventTargetMock {
  static latest;
  upload = new EventTargetMock();
  headers = {};

  constructor() {
    super();
    XMLHttpRequestMock.latest = this;
  }

  open(method, url) {
    this.method = method;
    this.url = url;
  }

  setRequestHeader(name, value) {
    this.headers[name] = value;
  }

  send(body) {
    this.body = body;
  }

  abort() {
    this.dispatch("abort");
  }
}

describe("chat attachment upload", () => {
  beforeEach(() => {
    vi.stubGlobal("FileReader", FileReaderMock);
    vi.stubGlobal("XMLHttpRequest", XMLHttpRequestMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("reads media as base64 and reports local read progress", async () => {
    const progress = vi.fn();

    await expect(fileToBase64({
      name: "photo.png",
      type: "image/png",
      data: "aGVsbG8="
    }, progress)).resolves.toBe("aGVsbG8=");
    expect(progress).toHaveBeenCalledWith(50);
  });

  it("reads documents with FileReader for Android WebView compatibility", async () => {
    await expect(readFile({
      name: "notes.txt",
      textContent: "hello"
    }, "readAsText")).resolves.toBe("hello");
  });

  it("sends the existing JSON Worker payload and reports upload progress", async () => {
    const body = {
      message: "inspect this",
      media: [{ mimeType: "image/png", data: "aGVsbG8=" }],
      documents: [],
      memory: ""
    };
    const controller = new AbortController();
    const progress = vi.fn();
    const response = sendChatRequest(body, "https://worker.example/", controller.signal, progress);
    const request = XMLHttpRequestMock.latest;

    expect(request.method).toBe("POST");
    expect(request.url).toBe("https://worker.example/");
    expect(request.headers["Content-Type"]).toBe("application/json");
    expect(JSON.parse(request.body)).toEqual(body);

    request.upload.dispatch("progress", { lengthComputable: true, loaded: 3, total: 4 });
    expect(progress).toHaveBeenCalledWith(75);

    request.status = 200;
    request.responseText = JSON.stringify({ reply: "I see the image." });
    request.dispatch("load");
    await expect(response).resolves.toEqual({ reply: "I see the image." });
  });

  it("surfaces Worker errors and cancels in-flight uploads", async () => {
    const failedResponse = sendChatRequest({}, "https://worker.example/", new AbortController().signal, vi.fn());
    const failedRequest = XMLHttpRequestMock.latest;
    failedRequest.status = 413;
    failedRequest.responseText = JSON.stringify({ error: "Request is too large." });
    failedRequest.dispatch("load");
    await expect(failedResponse).rejects.toThrow("Request is too large.");

    const controller = new AbortController();
    const cancelledResponse = sendChatRequest({}, "https://worker.example/", controller.signal, vi.fn());
    controller.abort();
    await expect(cancelledResponse).rejects.toMatchObject({ name: "AbortError" });
  });
});
