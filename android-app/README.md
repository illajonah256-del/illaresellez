# JJME Android app

This Android project packages the existing JJME customer storefront in an Android application shell.

- App name: JJME
- Android application ID: com.jjme.store
- Storefront: https://jjme.onrender.com
- API/backend: existing JJME Render service
- Payments: cash only, as configured by the JJME store

## Build

GitHub Actions builds a debug APK for device testing and an unsigned release Android App Bundle (AAB). The debug APK is for testing only. The release AAB must be signed with a private upload key before it can be submitted to Google Play. Never commit signing keys or passwords to this repository.

## Before Google Play publication

1. Create and verify a Google Play Console developer account.
2. Prepare the app icon, screenshots, store listing, privacy policy and Data safety declarations.
3. Generate and securely store an Android upload key; configure signing secrets in GitHub Actions.
4. Test the app on real Android devices and fix any issues.
5. Complete Google Play's testing and review requirements for the developer account.

The app loads the existing JJME website, so storefront and account functionality remain connected to the JJME backend.
