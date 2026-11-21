# Phase 1 manual verification

Run this checklist after filling `.env`, starting Redis, applying migrations, and running `pnpm dev`. Use a dedicated Google test account and documents you are comfortable using for development.

## Startup and configuration

1. Run `pnpm typecheck`, `pnpm test`, and `pnpm build` and confirm success.
2. Run `pnpm db:migrate` twice. The first run applies new migrations; the second reports that the database is current.
3. Start `pnpm dev` and open `http://localhost:5173`.
4. Check `http://localhost:3001/health`. Confirm the API reports its configured services accurately.
5. In a private browser window, call `/api/users/me` before sign-in and confirm an HTTP 401 response.

## Google sign-in

1. Click **Continue with Google**.
2. Select an account explicitly added as a test user in the development Google Cloud project.
3. Verify that the permissions are for read-only Drive and Gmail access; complete consent.
4. Confirm return to CareDesk and that your own account is displayed.
5. Reload the page and confirm the session survives. Browser developer tools should show `caredesk_session` as `HttpOnly`; application code should not put that token in localStorage.
6. Sign out and confirm private API calls fail and the UI returns to login.
7. Sign back in. Deny one required permission in a separate attempt and confirm the app reports that the required connection was not granted.

The two-step verification and account selection in Google's page are performed by the user. An automated local build cannot validate them without live credentials and consent.

## Family and aliases

1. Add father, mother and self entries with actual names.
2. Add aliases with Latin and Devanagari text, for example `Ramesh K.`, `K Ramesh`, and `रमेश`.
3. Save, reload and verify all names and aliases persist.
4. Add a date of birth using `DD/MM/YYYY` and confirm it remains the same calendar day after reload.
5. Edit a member's name or aliases. Delete a temporary extra member and verify it disappears.
6. Enter an empty name, invalid relation via an HTTP request, or an impossible date. Confirm validation rejects it with a readable error.

## Drive folder and preview

1. Create a test folder with a PDF, JPG/PNG and DOCX. Include an unsupported text file and a nested subfolder.
2. In CareDesk, browse/search for the folder and select it.
3. Refresh its preview. Only supported direct-child files should appear; the unsupported file and nested contents should not be inventoried.
4. Open a source link and confirm that it identifies the correct original Drive file.
5. Refresh again; saved item counts should not grow from duplicate rows.
6. If the folder contains more than one provider page, load additional pages and confirm distinct files are added.
7. Choose a different folder and confirm the old folder's saved preview is removed.
8. Remove the connected account's access to a selected shared folder, then refresh. Confirm a readable provider error without token data.

## Gmail query and label

1. Use the default query and review matching messages.
2. Change it to a narrow query known to match a message in the test account, such as a unique subject phrase.
3. Select a Gmail label and confirm both the label and query apply.
4. Save the source, refresh, and check that matching message metadata appears alongside Drive files.
5. Open a Gmail source link and verify the original message is reachable in the connected account.
6. Load the next provider page when available. Gmail's estimated count should not be presented as a guaranteed total.
7. Refresh again and confirm the same Gmail message is not duplicated.
8. Confirm normal previews have no message-body rendering or attachment download UI.

## Privacy, ownership, and deletion

1. Inspect the schema: item rows should contain metadata and source pointers, never file bytes or complete message text. Extraction and chunk tables should still be empty.
2. Use deliberately synthetic Aadhaar/PAN/policy-like test strings in source titles and confirm supported formats are masked to their final four characters.
3. Confirm the database's refresh-token value is ciphertext, not a readable Google token. Do not copy token values into logs or bug reports.
4. With two test accounts, verify neither account can read or mutate the other's family members, source IDs, or saved items by substituting IDs in a request.
5. Send a mutation without the correct CSRF header and confirm it is rejected.
6. Confirm Supabase `anon` and `authenticated` roles cannot read the CareDesk tables directly.
7. Use **Delete all my data** for the test account. Confirm the user's family, sources, items and dependent records disappear, and its old CareDesk session stops working.
8. Confirm the originals still exist in Google Drive and Gmail.

## Language and narrow screens

1. Change the language to Hindi and reload; confirm the saved preference persists.
2. Use a narrow viewport and confirm the onboarding controls, folder picker and item lists remain usable.
3. Navigate with a keyboard. Ensure form labels, focus states, disabled/loading states and error messages are visible.

## Expected Phase 1 completion

You can sign in with a configured Google test account, create a family, choose a supported Drive folder and Gmail query/label, and view the matching persisted metadata preview. Items stay pending. No extraction, alerts, notifications, embeddings, or Q&A run.
