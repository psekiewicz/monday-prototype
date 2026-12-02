# Model mowy

`vosk-model-small-pl.tar.gz` — polski model rozpoznawania mowy [Vosk](https://alphacephei.com/vosk/models)
`vosk-model-small-pl-0.22` (licencja Apache 2.0), przepakowany z `.zip` do `.tar.gz` z katalogiem `model/`,
bo tego formatu wymaga biblioteka `vosk-browser`:

```bash
unzip vosk-model-small-pl-0.22.zip && mv vosk-model-small-pl-0.22 model && rm model/README && tar czf vosk-model-small-pl.tar.gz model
```
