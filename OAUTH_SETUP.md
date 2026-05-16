# OAuth setup

Use the extension popup as the source of truth.

1. Load the extension.
2. Open the popup.
3. Press **Copy OAuth redirect URI**.
4. Paste that exact URI into the Google Cloud OAuth Web Application client under **Authorized redirect URIs**.
5. Save.
6. Wait briefly.
7. Press **Reconnect / repair session**.

Do not add the URI under JavaScript origins. It must be under Authorized redirect URIs.

If Google still says `redirect_uri_mismatch`, you are editing the wrong OAuth client or the URI in Console does not exactly match the popup value.
