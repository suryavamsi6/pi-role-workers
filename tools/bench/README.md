# Pi role workers: two distinct checks

Run in a disposable environment with Node 24.24.0 and Pi 1.10.0. Set
`PI_BIN` to an absolute path to Pi, or put `pi` on PATH. Both scripts
use clean temporary Pi profiles and loopback only. They do not use your
configured models. No paid provider, real Jev or Zeron desktop is exercised.

## Scripted integration replay

```sh
REPEATS=3 node tools/bench/replay.mjs > replay.json
```

[Recorded data](replay-results.json): six synthetic maintenance tasks, three
repeats each per arm. Arm order rotates. Each trial starts Pi, verifies the
tool round-trip and exits (30s, 8 chat calls and 2 classifications maximum).
The server scripts the decisions: zero workers on sequential tasks, one
Reviewer on review tasks, Explorer and Reviewer on independent tasks. Each
worker reads a real source file. The classifier stub returns fixed probabilities
by role, not by accuracy. The runner verifies that both positive and negative
advice get back to the parent without changing worker completion.

| Arm | Trials | Median wall ms | Chat calls | Classifications | Chat request bytes | Classifier bytes |
|---|---:|---:|---:|---:|---:|---:|
| Solo | 18 | 637.5 | 36 | 0 | 108,408 | 0 |
| Selective | 18 | 1,463 | 72 | 0 | 240,942 | 0 |
| Selective + mock advice | 18 | 1,468.5 | 72 | 18 | 241,956 | 9,267 |

Wall time includes process startup but not the separate oracle. CPU contention
and caching vary; these are observations, not service latency predictions.
Request bytes are not billed tokens. Calls doubled under this scripted workload,
which is a reason to keep simple changes local. It is not evidence about
whether a model delegates correctly, or whether a real classifier is worthwhile.

Oracle sanity check, independent of the model: the six hand-written decoys
all passed visible smoke tests and failed the held-out tests. All six reference
solutions passed both. Repeating those controls does not increase the sample
size or imply any agent solved a task.

## Local model pilot

Use [Qwen3-1.7B-Q8_0.gguf](https://huggingface.co/Qwen/Qwen3-1.7B-GGUF/tree/90862c4b9d2787eaed51d12237eafdfe7c5f6077)
(SHA-256 `061b54daade076b5d3362dac252678d17da8c68f07560be70818cace6590cb1a`)
and llama.cpp b13358. In separate terminals on the same machine:

```sh
llama-server -m Qwen3-1.7B-Q8_0.gguf -a qwen3-local --host 127.0.0.1 --port 18417 \
  -t 7 -tb 8 -c 16384 --no-warmup -b 128 -ub 128 -np 2 --jinja \
  --reasoning off --temp 0 --seed 1234 --no-webui
node tools/bench/local.mjs > local.json
```

The two tasks are deliberately small: page-count (one file) and cart-rules
(two independent files). The same prompt, initial sources, and model run with
just read or read plus optional spawn and wait. Delegation is **not forced**.
Each arm gets up to 5 model requests total, 256 generated tokens per call,
1,280 generated tokens total and 150s per task. Input sizes can differ.
A local proxy collects model-reported usage across parent and children.
The server can reuse prompt cache between trials, so wall times are not
independent. The source directories contain no tests or answers. The evaluator
accepts only a JSON filename-to-expression mapping with restricted arithmetic,
places accepted replacements into separate temporary copies and runs the tests.
Invalid output counts as a failed task, not a failing JS assertion. Run only
these trusted fixtures in an isolated environment; input validation isn't a sandbox.

[Recorded pilot](local-results.json). Two tasks with one attempt each cannot
establish superiority, infer results on stronger models, or measure Jev's
accuracy. Always inspect childRequests; if zero this compares access to tools,
not actual delegated work.

| Arm | Accepted repairs | Requests (child) | Input / output tokens | Total wall time |
|---|---:|---:|---:|---:|
| Solo | 0/2 | 5 (0) | 4,352 / 400 | 48.010 s |
| Workers available | 0/2 | 10 (2) | 13,223 / 477 | 77.374 s |

Neither page-count response satisfied the output contract. On cart-rules solo
returned invalid JSON and the worker-enabled run made two child requests
before exhausting the five-request budget. These are model requests, not
necessarily distinct agents. No generated submission reached the held-out
assertions. Fenced JSON was already accepted by the same parser in both arms.
The extra overhead was real in this smoke, but the format failures and small
sample make it unsuitable for conclusions about coding accuracy.
## Additional one-fixture Qwen3-4B check

Repeat the same local server command with
[Qwen3-4B-Q4_K_M.gguf](https://huggingface.co/Qwen/Qwen3-4B-GGUF)
(SHA-256 `7485fe6f11af29433bc51cab58009521f205840f5b4ae3a32fa7f92e8534fdf5`)
in place of the 1.7B model, keeping alias `qwen3-local` and server flags.

```sh
BENCH_TASK=page-count node tools/bench/local.mjs > local-4b.json
```

[Recorded pair](local-4b-results.json): solo and selective both failed the
expression contract before the code tests ran. Neither spawned a worker.
Solo took 18.808 s and 832 input tokens; selective took 23.991 s and 1,418
input tokens. Both generated 23 tokens. This single pair is not an
effectiveness comparison for active worker delegation.
