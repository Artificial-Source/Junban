# Offline English voice review

| AdvisorDocs finding | Disposition |
| --- | --- |
| Pin both the source dictionary and its full license; do not imply a clean artifact from source alone. | The reviewer independently retrieved both inputs and reproduced all 124,101 rows of the derived lexicon at `4500d18`. The native distribution manifest also requires its exact digest. See `public/licenses/sources.json`. |
| An old offline selection must not silently authorize a potentially remote browser voice. | Fixed. A saved but unavailable local voice suppresses synthesis until an explicit selection in Settings. The speech-to-text preference is independent. `useLocalVoiceAdapters.test.tsx` exercises the upgrade and subsequent opt-in. |
| Task amounts lost their currency. | Fixed. USD, GBP and EUR are expanded with units and fractional cents/pence. `english.test.ts` includes contrasting currencies. |

We did not patch the prebundled JS wrapper: removing its import graph entirely makes it possible to inspect the shipped pronunciation data separately. HeadTTS would require auditing the license and provenance of additional rule and lexicon inputs; porting Flite's English letter-to-sound rules would add another implementation and mapping layer. The verified dictionary and Junban's own rules are sufficient for this English-only scope.
