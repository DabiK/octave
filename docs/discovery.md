# Finding Python operations by intent

Octave still exposes a single tool, `python_repl`. After opting in, call the synchronous `discover` object inside a cell. It searches the catalog without running the suggested code.

```python
print(discover())                              # families in this session
print(discover("show an interactive HTML form"))
print(discover("lire la fin d'une commande en arrière-plan", limit=2))
print(discover.backend)                        # last lookup mode
print(discover("job.tail"))                    # exact name, no model
help(process.start)
```

Results use English. Each card provides a name, signature, async flag and usage. A method on a returned object also shows an example of how to get the handle. The default is three results. A limit from 1 to 8 and a query of 1 to 512 characters keep the response small. A property has an empty signature. A known but hidden operation returns an empty list on exact lookup.

The session supplies its role, access, model and interface profile. For instance, a leaf cannot discover recursive delegation, and a disconnected widget board does not offer `ui.show`. The host checks permissions and runtime state again on execution. A returned handle, a connected service, valid data or an active turn may still be required. Use `help(obj)` to verify details. A nearest neighbor can be unrelated to the request.

## Local installation

Discover is off by default. Run in a terminal, `scripts/install.sh` offers it and keeps your choice on later runs. It never asks in CI or without a terminal. A disabled session imports no discovery module, binds no search object and adds no search hint to the system prompt. Start Ollama locally on `127.0.0.1:11434`. During onboarding or in **Settings → Discover**, choose **Install and enable**. The same actions are available from the checkout.

```sh
scripts/install.sh --with-discovery   # install without the question
npm run setup:discovery              # existing installation
npm run disable:discovery            # keep the downloaded model
```

Activation downloads [EmbeddingGemma 300M](https://ollama.com/library/embeddinggemma) through the local Ollama CLI if missing (about 622 MB). The repository ships a [precomputed index](../tools/discovery/embeddinggemma-v1.bin) covering the bilingual operation descriptions. There is no external vector database. Setup verifies the bundle and reuses it without encoding the catalog if the model digest matches. A missing or incompatible bundle triggers a local rebuild during explicit setup. A live session never downloads a model or rebuilds the index. `--offline` does not accept `--with-discovery`.

Each installation has a separate `.harness-state/discovery/enabled.json` marker. Activation writes it only after success. Turning Discover off stores that choice there too. The settings change takes effect on the next new or resumed session. Running sessions keep their existing profile. Disabling keeps the model and index. Reinstalling, offline installation, doctor and updates preserve the choice. If setup fails after you accept during installation, Octave is still installed and the next installation asks again. With `--with-discovery`, a failed setup stops the installation.

The index stores 768-dimensional float32 vectors, the model digest, input prefixes, a catalog hash and a payload checksum. A local cache lives in `.harness-state/discovery/`. If it goes stale, the runtime checks the versioned bundle. The query and document encoders must share a compatible vector space. For Gemma we use the [recommended retrieval prefixes](https://ai.google.dev/gemma/docs/embeddinggemma/inference-embeddinggemma-with-sentence-transformers).

Free-text queries go to the local Ollama service. Never include secrets. Exact names and family lists require no inference. **Only after activation**, restricted or offline kernels, filtered workers and guests use BM25. BM25 also covers unavailable inference or invalid indexes. Check `discover.backend` to see the last search mode. The host enforces permissions on each operation.

## Updating the bundle

Run `npm run build:discovery` with the local model installed. It scans registered Python facades without executing them, adds public methods and properties from their English docstrings, updates signatures, retains curated descriptions and rebuilds the bundle. Add a French description to improve bilingual keyword search. Register new facade classes and top-level functions in [check_catalog.py](../tools/discovery/check_catalog.py). Removed operations require explicit catalog review.

Run `npm run check:discovery` without a model to verify catalog coverage and artifact integrity. These checks also run in `npm run check`. Include the source, [catalog](../python/octave_capabilities.json) and binary index in the same change so updating the checkout distributes matching files.

## Reproducing the benchmark

```sh
npm run bench:discovery -- --output .harness-state/gemma.json
npm run bench:discovery -- --model qwen3-embedding:0.6b --output .harness-state/qwen-small.json
npm run bench:discovery -- --model qwen3-embedding:4b --output .harness-state/qwen-large.json
npm run bench:discovery -- --lexical-only
```

Install the selected model first. Use `--port` for an isolated Ollama instance on loopback. These commands do not change the installation choice. Use `--output path.json` to preserve each run. The default output is `.harness-state/discovery/benchmark.json`. The [query pairs](../tools/discovery/queries.json) and [operation descriptions](../python/octave_capabilities.json) were written independently. The [benchmark](../tools/discovery/benchmark.py) results below used the 82 operations available before the addition of `observe`, including handles and properties. The 85 paired intents include 18 direct requests, 28 paraphrases, 27 easily confused cases, six requiring two targets and six unsupported cases. Together they reference 73 distinct operations. The query file has since gained two intents for `advise`.

Each supported intent is evaluated in both French and English. The primary metric counts a success when **all required targets** are in the first three results. Hit@1 counts any expected target in first place. The experiment compares English, French and bilingual descriptions with unchanged operation names. It directly tests ranking without the runtime's exact-name shortcut or role filtering. Vector retrieval uses cosine similarity over normalized embeddings. Hybrid uses reciprocal rank fusion with weights 0.4 for BM25 and 0.6 for cosine and offset 5.

| Bilingual descriptions | Hit@1 | All targets in top 3 | French top 3 | English top 3 | All targets in top 5 |
| --- | ---: | ---: | ---: | ---: | ---: |
| BM25 | 57.6% | 116/158 (73.4%) | 65.8% | 81.0% | 81.0% |
| Qwen3 Embedding 0.6B | 78.5% | 146/158 (92.4%) | 88.6% | 96.2% | 96.2% |
| Qwen3 Embedding 4B | 78.5% | 143/158 (90.5%) | 89.9% | 91.1% | 93.7% |
| EmbeddingGemma 300M | 86.1% | 151/158 (95.6%) | 93.7% | 97.5% | 96.2% |
| Hybrid with EmbeddingGemma | 78.5% | 146/158 (92.4%) | 89.9% | 94.9% | 96.2% |

Gemma ranked an expected operation first on 136 of 158 supported queries, compared with 124 for each Qwen model. Against Qwen 0.6B the difference was +7.6 percentage points for Hit@1 (paired bootstrap interval +1.3 to +13.9 points) and +3.2 for top-three coverage (0.0 to +6.3). These exploratory intervals use 3,000 resamples of 79 intent pairs. They do not account for model selection. With English-only descriptions, Gemma also covered 151/158 in the top three. Bilingual cards helped lexical fallback.

On the Apple M5 Max test machine, median warm query encoding took 16.8 ms for Gemma, 14.0 ms for Qwen 0.6B and 58.9 ms for Qwen 4B in one run. Server startup, machine load and model residency vary. Replaying the shipped float32 index reproduced all 158 supported top-three rankings.

The vector and hybrid rankings returned neighbors on all 12 unsupported queries. BM25 did so on nine. No relevance threshold was tuned on these cases. Ranking quality alone does not establish a reduction in agent latency or token use.
