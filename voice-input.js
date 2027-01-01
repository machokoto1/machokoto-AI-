export function voiceInputErrorMessage(error) {
  switch (error) {
    case "not-allowed":
    case "permission-denied":
    case "NotAllowedError":
      return "Microphone access was denied. Allow it in Android app permissions or your browser settings, then try again.";
    case "service-not-allowed":
      return "Speech recognition is blocked. Allow microphone access and enable a speech recognition service.";
    case "audio-capture":
      return "No microphone is available. Check your device microphone and try again.";
    case "network":
      return "Speech recognition could not connect. Check your internet connection and speech service.";
    case "no-speech":
      return "No speech was detected. Speak closer to the microphone and try again.";
    case "language-not-supported":
      return "Speech recognition does not support this language on your device.";
    case "aborted":
      return "Voice input stopped.";
    default:
      return "Voice input failed" + (error ? " (" + error + ")" : "") + ". Try again or type your message.";
  }
}
