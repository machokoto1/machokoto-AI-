# machokoto-AI-

## Deploy the chat Worker

The `Deploy Machokoto AI Worker` workflow runs after changes to the Worker or
Wrangler configuration, and can also be started manually. Add these repository
Actions secrets before deployment:

- `CLOUDFLARE_API_TOKEN` with permission to deploy Workers and Durable Objects.
- `CLOUDFLARE_ACCOUNT_ID` for the Cloudflare account hosting `machokoto-ai`.

The Worker also needs an existing `GEMINI_API_KEY` or `GEMINI_API_KEY_2` secret
in Cloudflare. Wrangler configures the `RATE_LIMITER` Durable Object binding and
its initial SQLite migration.

The chat keeps its Gemini key in the Worker; it is never included in the
frontend. Chat requests can include up to four attachments total: JPEG, PNG,
WebP, or supported video files (8 MB combined), and TXT, Markdown, CSV, JSON,
XML, or YAML documents (512 KB combined). Unsupported formats are rejected
with a clear message. Permanent memory is stored in the browser and included
with chat requests, so avoid saving sensitive information there.

## Download the Android debug APK

The `Build Machokoto AI APK` workflow builds the Android WebView app for pushes
to `main`, pull requests that touch `android/`, and manual workflow runs. Open
the successful workflow run in GitHub Actions and download the
`Machokoto-AI-APK` artifact. It contains `app-debug.apk` for package
`com.machokoto.ai`. This debug APK is intended for testing and is not a
Play-Store release build.

The Android app uses the system document picker to select images, videos, and
supported text documents. Android grants access only to the files the user
selects, so the app does not request broad storage permissions. The chat
reports file-read and upload progress, and shows selection, success, and error
messages. Image and video attachments share an 8 MB total limit; documents are
limited to 512 KB and supported TXT, Markdown, CSV, JSON, XML, and YAML files.
Voice input prompts for Android's microphone permission and requires an
available speech-recognition service and internet connection.

## Install Machokoto AI

Open [Machokoto AI](https://machokoto1.github.io/machokoto-AI-/machokoto-chat.html)
in a supported browser and install it as a web app. On Android, use the browser's
Install app prompt or menu. On Windows, macOS, and Linux, use Install in Chrome
or Edge; on macOS Safari, use File > Add to Dock. The app shell can open offline
after it has been loaded once, but AI replies require an internet connection.

The `Build Machokoto AI desktop apps` workflow also packages native installers
for Windows (`.exe`), macOS (`.dmg`), and Linux (`.AppImage`). Download them from
the corresponding successful GitHub Actions run. These apps load the hosted
frontend, so they also need an internet connection for AI replies. The desktop
installers are unsigned; Windows and macOS may show their standard first-run
security warnings.
