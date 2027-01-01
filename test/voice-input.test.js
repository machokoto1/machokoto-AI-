import { describe, expect, it } from "vitest";
import { voiceInputErrorMessage } from "../voice-input.js";

describe("voice input errors", () => {
  it("explains how to enable a denied microphone", () => {
    expect(voiceInputErrorMessage("not-allowed")).toContain("Android app permissions");
    expect(voiceInputErrorMessage("NotAllowedError")).toContain("browser settings");
  });

  it("explains when a microphone or speech service is unavailable", () => {
    expect(voiceInputErrorMessage("audio-capture")).toContain("No microphone is available");
    expect(voiceInputErrorMessage("service-not-allowed")).toContain("speech recognition service");
    expect(voiceInputErrorMessage("language-not-supported")).toContain("does not support this language");
  });

  it("gives distinct network, no-speech, and aborted messages", () => {
    expect(voiceInputErrorMessage("network")).toContain("internet connection");
    expect(voiceInputErrorMessage("no-speech")).toContain("No speech was detected");
    expect(voiceInputErrorMessage("aborted")).toBe("Voice input stopped.");
  });

  it("preserves the reported error for other recognizer failures", () => {
    expect(voiceInputErrorMessage("unknown-error")).toContain("(unknown-error)");
  });
});
