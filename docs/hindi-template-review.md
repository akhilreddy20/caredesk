# Hindi template review sheet

**Status: pending human native-speaker review.** No reviewer or review date has been supplied. The template metadata remains `reviewStatus: "draft"`.

This sheet is a concrete review packet, not a certificate of review. Automated language review has checked placeholder alignment and identified wording improvements, but it does not satisfy the requested human review.

## Material to review

The authoritative wording is in `apps/api/src/drafts/i18n/hi.json`. Compare it with `en.json` for the intended meaning. Review all four draft kinds, the labels for every supported document type, the localized warnings and all document-specific checklist entries.

The examples below were rendered from the current TypeScript renderer and Hindi JSON using synthetic facts. No user records, original documents, email bodies or network services were used to produce them. They demonstrate wording only; they do not demonstrate a real policy, payment or provider contact.

### Synthetic facts

| Slot | Synthetic value |
| --- | --- |
| Document type | Health insurance |
| Holder | रमेश कुमार |
| Provider | उदाहरण बीमा |
| Provider contact | `renewals@example.invalid` — deliberately non-deliverable example address |
| Reference suffix | `4321`, displayed as `••••4321` |
| Recorded expiry | 31/12/2026 |
| Recorded notice due date | 14/12/2026 |
| Latest dated receipt premium | ₹18,000.00 |
| Amount stated in renewal notice | ₹18,420.00 |

For provenance review, treat these as three labelled synthetic source records: **A: policy** supplies holder/provider/reference/expiry; **B: renewal notice** supplies the contact, due date and stated amount; **C: dated premium receipt** supplies the previous premium. The renderer examples receive those resolved facts directly. The real API separately lists the owned source item IDs and field provenance; the example labels A/B/C are not real database IDs.

## 1. Renewal email

Recipient: `renewals@example.invalid`

Subject:

```text
नवीनीकरण की जानकारी: स्वास्थ्य बीमा / ••••4321
```

Body:

```text
नमस्ते,

कृपया नीचे दिए गए दस्तावेज़ के नवीनीकरण की ज़रूरतों की पुष्टि करें। यह जानकारी जुड़े रिकॉर्ड से ली गई है और इसे मूल दस्तावेज़ों से मिलाना बाकी है।

दस्तावेज़: स्वास्थ्य बीमा
धारक का नाम: रमेश कुमार
सेवा प्रदाता: उदाहरण बीमा
प्रदाता का संपर्क: renewals@example.invalid
पॉलिसी / संदर्भ के अंतिम चार अंक या अक्षर: ••••4321
दर्ज समाप्ति तारीख: 31/12/2026
सबसे हाल में दर्ज प्रीमियम: ₹18,000.00
दर्ज भुगतान की अंतिम तारीख: 14/12/2026

किसी भी भुगतान से पहले कृपया नवीनीकरण की वर्तमान राशि, भुगतान की अंतिम तारीख और ज़रूरी दस्तावेज़ों की पुष्टि करें। कोई नया दस्तावेज़ या रसीद उपलब्ध हो तो कृपया साझा करें।

धन्यवाद।
```

Reviewer focus: Is this a polite enquiry rather than an instruction or claim that renewal is complete? Is the distinction between the previous recorded premium and the amount currently requested clear? Does the masked reference remain understandable without inviting disclosure of the full number?

## 2. Checklist

```text
उपलब्ध दस्तावेज़ तैयार रखें

दस्तावेज़: स्वास्थ्य बीमा
धारक का नाम: रमेश कुमार
सेवा प्रदाता: उदाहरण बीमा
पॉलिसी / संदर्भ के अंतिम चार अंक या अक्षर: ••••4321

तैयारी के सुझाव — स्वास्थ्य बीमा:
• पॉलिसी विवरण और बीमे में शामिल परिवार के सदस्यों की सूची तैयार रखें।
• सबसे हाल की प्रीमियम रसीद और नवीनीकरण सूचना तैयार रखें।
• बीमा कार्ड और बीमा कंपनी के माँगे गए पहचान दस्तावेज़ तैयार रखें।
• नवीनीकरण की राशि, अंतिम तारीख और ज़रूरी चिकित्सा दस्तावेज़ों की बीमा कंपनी से पुष्टि करें।

यह तैयारी की सूची है। इससे दस्तावेज़ उपलब्ध होने या हर दस्तावेज़ ज़रूरी होने की पुष्टि नहीं होती। मूल रिकॉर्ड और प्रदाता की ज़रूरतें जाँचें।
```

Reviewer focus: Do the heading and closing make it clear that these are preparation suggestions? The text must not claim that all documents already exist or are mandatory. Repeat this review for the other 14 document types in `hi.json`, especially RC/PUC, driving licence, identity, lab report and warranty.

## 3. Parent message

```text
नमस्ते रमेश कुमार, आपके कागज़ों में इस दस्तावेज़ की जानकारी देखनी है: स्वास्थ्य बीमा। दर्ज समाप्ति तारीख 31/12/2026 है। दर्ज भुगतान की अंतिम तारीख 14/12/2026 है। जब समय मिले, बताइएगा कि कोई नया दस्तावेज़ या रसीद आपके पास है या नहीं। हम साथ में देख लेंगे और अगला कदम लेने से पहले जानकारी की पुष्टि कर लेंगे।
```

Reviewer focus: Does this sound like one short, warm paragraph to a parent, without sounding alarming, bureaucratic or condescending? The holder may be any recorded family member, so it must not invent “Dad”, “Mom”, a gender, an honorific or a family relationship. Check that every document label fits the neutral clause after the colon.

## 4. Payment note

```text
भुगतान से पहले जाँचने वाली जानकारी

दस्तावेज़: स्वास्थ्य बीमा
धारक का नाम: रमेश कुमार
सेवा प्रदाता: उदाहरण बीमा
पॉलिसी / संदर्भ के अंतिम चार अंक या अक्षर: ••••4321
सूचना या बिल में दर्ज राशि: ₹18,420.00
दर्ज भुगतान की अंतिम तारीख: 14/12/2026
सबसे हाल में दर्ज प्रीमियम: ₹18,000.00

मूल सूचना या बिल से राशि, अंतिम तारीख और भुगतान के सही प्राप्तकर्ता की पुष्टि करें। अगला भुगतान करने से पहले जाँचें कि कोई राशि अभी बाकी है या भुगतान पहले ही दर्ज हो चुका है। पिछली प्रीमियम रसीद से वर्तमान बकाया राशि तय नहीं होती। यह नोट भुगतान हो जाने की पुष्टि नहीं करता।
```

Reviewer focus: Is ₹18,420 clearly the amount stated in a source, rather than a guaranteed current balance? Is ₹18,000 clearly the previous recorded premium? The note must not imply payment was made, an account is overdue, or a particular payment destination is verified.

## Unknown and conflicting values

For the following renewal-email example, holder, provider contact, expiry, due date and previous premium are deliberately absent. The template keeps the provider and masked reference, shows unknown required facts, and omits the optional contact/due-date lines:

```text
नमस्ते,

कृपया नीचे दिए गए दस्तावेज़ के नवीनीकरण की ज़रूरतों की पुष्टि करें। यह जानकारी जुड़े रिकॉर्ड से ली गई है और इसे मूल दस्तावेज़ों से मिलाना बाकी है।

दस्तावेज़: स्वास्थ्य बीमा
धारक का नाम: अज्ञात
सेवा प्रदाता: उदाहरण बीमा
पॉलिसी / संदर्भ के अंतिम चार अंक या अक्षर: ••••4321
दर्ज समाप्ति तारीख: अज्ञात
सबसे हाल में दर्ज प्रीमियम: अज्ञात

किसी भी भुगतान से पहले कृपया नवीनीकरण की वर्तमान राशि, भुगतान की अंतिम तारीख और ज़रूरी दस्तावेज़ों की पुष्टि करें। कोई नया दस्तावेज़ या रसीद उपलब्ध हो तो कृपया साझा करें।

धन्यवाद।
```

The missing-slot list for that example is `holder`, `expiry_date`, `last_premium`; optional hidden fields are not listed as required. A missing parent-message holder produces the generic greeting `नमस्ते,`.

Review these warning examples in context:

| Situation | Hindi warning |
| --- | --- |
| Expiry conflict | जुड़े रिकॉर्ड में समाप्ति की तारीख अलग है। ड्राफ्ट में कोई तारीख नहीं चुनी गई है। |
| Payment amount conflict | जुड़े रिकॉर्ड में देय राशि अलग है। भुगतान करने से पहले राशि की पुष्टि करें। |
| Contact conflict | प्रदाता के एक से अधिक संपर्क मिले हैं। कुछ भी भेजने से पहले सही प्राप्तकर्ता की पुष्टि करें। |
| Missing receipt issue date | किसी रसीद में जारी होने की विश्वसनीय तारीख नहीं है, इसलिए उससे सबसे हाल का प्रीमियम तय नहीं किया जा सकता। |

Confirm that “अज्ञात” is clear in these slots and that conflict warnings do not accidentally choose one source, assert urgency or imply that a payment should proceed.

## Human review checklist

- [ ] The reviewer is a human native Hindi speaker and has read the actual final `hi.json`.
- [ ] All four rendered examples sound natural for the intended adult/family audience.
- [ ] The parent message remains one warm paragraph for every document label and for a missing holder.
- [ ] Dates, amounts, suffixes, holder/provider names and contact addresses are preserved literally; no fact is added.
- [ ] Required unknown fields and optional omitted lines are understandable.
- [ ] Expiry, payment deadline, previous premium and amount stated in a notice remain distinct concepts.
- [ ] Payment/renewal wording does not claim completion or a verified balance/contact.
- [ ] All 15 checklist variants remain suggestions, not invented mandatory requirements.
- [ ] All localized warnings are clear, including ambiguous policy, incomplete context and stale/review-only sources.
- [ ] Placeholder names, conditions and template keys remain unchanged.
- [ ] Final edits have been rendered again for all four kinds and reviewed with both complete and missing facts.

## Record the actual decision

| Review field | Entry |
| --- | --- |
| Reviewer name | Pending |
| Native Hindi speaker confirmed | Pending |
| Actual review date | Pending |
| Reviewed template file/version | Pending |
| Requested changes | Pending |
| Approved after final edits | Pending |

Keep the JSON status as `draft` while any review or edit remains unresolved. Only after actual human approval set `reviewStatus` to `native_reviewed`, put the reviewer's real name in `nativeReview.reviewer`, set `nativeReview.reviewedAt` to the actual `YYYY-MM-DD` date, and record the scope of review in `nativeReview.notes`. Then rebuild/restart so the reviewed file and its new fingerprint are installed.

Passing schema checks verifies metadata completeness; it does not prove that a human review occurred. This sheet must not be described as completed native-speaker review until the decision fields above are filled truthfully.
