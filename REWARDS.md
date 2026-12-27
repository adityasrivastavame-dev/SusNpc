# Riviera pass

Open **Account → Riviera pass** to see your balance, rank and points awaiting review. **My activity** shows the decision for each report and confirmation. A reviewed sighting earns 10 points for the reporter and 2 for each distinct rider who confirmed it before the decision. A declined sighting earns zero and leaves the live map immediately. The three contributors to a verified new stop still earn 1 point each.

## Enable admin review

1. Have the intended reviewer sign in to SusNpc and copy their UID from **Firebase Console → Authentication → Users**. Use the UID, never an email address or a username.
2. Compare [firestore.rules](firestore.rules) to the rules already deployed in the project. Preserve unrelated restrictions. Remove any overlapping allow-all rules. Check for pre-existing documents in the new collections, especially untrusted entries in `rewardAdmins`.
3. Coordinate the rules release with the new frontend. Older clients try to pay points directly and their writes will fail under the new rules. In **Firestore Database → Rules**, publish the reviewed rules. Alternatively, with the Firebase CLI authenticated to the intended project, run `firebase deploy --only firestore:rules --project YOUR_PROJECT_ID` from the repo root. Deploying the website on Vercel does not publish these rules.
4. In **Firestore Database → Data**, create collection `rewardAdmins` with the reviewer’s UID as the document ID. Set a Boolean field `enabled` to `true`. Only a trusted project operator should do this. To revoke access, change it to `false`.
5. Sign in as the reviewer and open **Account → Review queue**. Verify the line, stop and local time against independent information. Confirmations are supporting context. Open **Review report** and choose **Verify & award** or **Decline**. Decisions are final. Participants need another admin to decide their reports.

The client needs the existing Firebase environment variables and a working sign-in provider. A timetable-only Vercel preview has no live accounts or moderation.

## Accounting and privacy

- The public map shows a report immediately for up to 30 minutes. The private review survives expiry. The 15-minute server-side lock covers both submissions and confirmations.
- The alert and its review share the same document ID. An approval fixes the list of recipients. The pass reads each approved receipt once, with the reporter first in the member list. The admin decision and a private audit entry commit together. The local browser remembers the last celebration only.
- Existing credited points in `users.points` form the opening balance. New credits come from `reportReviews` and versioned `community_stops` receipts. Old pending totals lack linked receipts and are excluded from the new queue. Reconcile any legacy pending amounts separately.
- Never put a TTL on the receipt collections. Removing receipts changes balances. Only participants and admins can read a review, and only admins can read the audit. Public alerts still contain pseudonymous Firebase UIDs, stop coordinates and timestamps. No photos, names of sighted people or new identity fields are collected.
- Ranks unlock at 0, 10, 30, 60 and 100 points. Points have no monetary value.

## Tests

Run `node --test tests/*.mjs` for the reward and timetable logic. The separate Firestore suite uses a disposable emulator project with test identities. With Node 22 or 24 and Java 21 installed, run the following from the repository root.

```sh
npm install --prefix tests/firestore --no-package-lock
npm test --prefix tests/firestore
```

The emulator suite covers private history, admin access, duplicate confirmation, concurrent decisions, alert removal, profile updates and three-person stop verification.
