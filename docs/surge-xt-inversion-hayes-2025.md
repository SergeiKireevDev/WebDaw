# Surge XT sound matching with flow matching: Hayes et al. (2025) and follow-ups

Research note, compiled 2026-12-11 from the arXiv full texts and the code repository.

## Reference

**Ben Hayes, Charalampos Saitis, György Fazekas.** *Audio synthesizer inversion in symmetric parameter spaces with approximately equivariant flow matching.* ISMIR 2025. Queen Mary University of London.

- Paper: <https://arxiv.org/abs/2506.07199>
- Audio examples: <https://benhayes.net/synth-perm/>
- Code: <https://github.com/ben-hayes/synth-permutations> (MIT, PyTorch Lightning + Hydra)

## How far they got

- **In-domain (sounds made by Surge XT itself): works well.** The flow-matching model roughly halves the spectral error of the best regression baseline on a 165-parameter Surge XT setup with effects.
- **Real audio (NSynth, FSD50K): clearly worse in 2025**, and the authors said this was not their focus. Their September 2026 follow-up largely closes that gap.
- **Single notes only.** Every paper in this line matches one note of 3–4 seconds. None of them handles a multi-note MIDI phrase.
- **Fixed modulation routing and a fixed effect chain.** The free modulation matrix, scene B, and most effects are out of scope.
- **Code is public but thinly documented.** The README is still a pre-conference stub listing where things live; it does not mention pretrained checkpoints or a downloadable dataset. Last push was October 2025.

## The idea

Many parameter settings produce the same sound (swap oscillator 1 and 2, swap two filters, etc.). A regression network trained on such data averages the equivalent answers and lands on a patch that matches none of them. The paper's three steps:

1. **Treat it as conditional generation**: learn `p(parameters | audio)` with a continuous normalizing flow trained by flow matching, and sample from it.
2. **Make the model permutation-equivariant**, so it cannot distinguish equivalent orderings and only has to learn one mode per sound. The vector field is a Diffusion Transformer without positional encoding.
3. **Param2Tok**: learn which parameters go into which transformer token, so the symmetries are discovered from data instead of hand-coded. It is initialised almost fully symmetric and training breaks the symmetry where the synth is not symmetric. An L1 penalty (weight 0.01) keeps the assignment sparse.

A toy experiment (`k`-osc: a sum of `k` identical oscillators, `k` = 4 to 32) confirms the argument: regression fails when the oscillators are interchangeable, the equivariant flow fails when they are not, and Param2Tok is on par with the best model in both cases.

## Protocol on Surge XT

### Dataset

| Item | Value |
|---|---|
| Size | 2 million sounds per dataset, 10,000 held-out test sounds |
| Rendering | `pedalboard` hosting the Surge XT plugin (not `surgepy`), so only host-exposed parameters |
| Audio | Stereo, 44.1 kHz, 4 seconds |
| Note | One note per sound; pitch uniform over two octaves centred on C4; note-on and note-off times uniform within the 4 s window |
| Pitch and timing | Treated as parameters to predict, not given to the model |
| Surge Simple | 92 parameters: 3 oscillators, 2 filters, 3 envelopes, 5 LFOs, some globals; no discrete or routing parameters |
| Surge Full | 165 parameters, many discrete, some that change internal routing, plus effects |

Configuration choices:

- Scene B is muted; only one scene is used.
- Effects are fixed to Chorus, Delay and Reverb II.
- Modulation routing is fixed: LFO 1–2 to the two filter cutoffs, LFO 3–5 to the three oscillator pulse widths, LFO 6 as an ADSR mapped to global pitch.
- A base preset sets every unused parameter to a sensible default.

Sampling:

- Continuous parameters are uniform on their range, rescaled to [-1, 1] for training.
- Discrete parameters are uniform over their values and one-hot encoded.
- Some values are favoured: each LFO amplitude is 0 with 50% probability, and the waveshaper is "None" with 50% probability.
- Ranges are truncated where extremes are useless (gains up to +48 dB, 30 s attack times).
- Parameters are sampled at random on purpose, not taken from presets, because the method assumes the prior is symmetric.

### Model

| Part | Detail |
|---|---|
| Input | Mel spectrogram, 128 bands, 25 ms window, 10 ms hop, standardised with training-set statistics |
| Audio encoder | Audio Spectrogram Transformer, 8 layers, dimension 512, 8 heads, patch 16, stride 10 |
| Conditioning | 8 learned query tokens through the encoder, one per decoder layer, injected with adaptive layer norm |
| Vector field | Diffusion Transformer, 8 layers, dimension 512, 8 heads, 128 Param2Tok tokens |
| Size | 40.2M parameters |
| Discrete parameters | Same Gaussian source as continuous ones; not constrained to the simplex |

### Training and sampling

- Rectified-flow probability path with minibatch optimal-transport coupling (Hungarian algorithm).
- 1 million steps, batch size 128, Adam, learning rate 1e-4 decayed to 1e-6 on a cosine schedule.
- BFloat16 mixed precision, gradient norm clipped at 0.5.
- Conditioning dropout 10%; classifier-free guidance scale 2.0 at inference.
- Sampling: 100 steps of 4th-order Runge-Kutta.
- The paper does not state the GPU type or training time.

### Baselines

- **AST regression** (Bruford et al.), 45.3M parameters.
- **VAE + RealNVP** (Le Vaillant et al.), 39.5M / 44.3M parameters. It collapsed to predicting average values despite tuning.
- **CNF (MLP)**: the same flow with a non-equivariant residual MLP, 41.6M parameters, to separate "generative" from "equivariant".

### Metrics

All are computed on audio re-rendered from the predicted parameters. Parameter-space error is rejected as misleading under symmetry.

- **MSS**: mean absolute error on log-mel spectrograms at three resolutions (10/25/100 ms windows; 32/64/128 bands).
- **wMFCC**: dynamic-time-warping cost between 20-coefficient MFCC series; tolerant of small timing and pitch errors.
- **SOT**: spectral optimal transport (Wasserstein-1 between normalised spectra); sensitive to pitch distance.
- **RMS**: cosine similarity of frame-wise energy envelopes.

## Results (2025 paper, Table 1)

Lower is better except RMS. Mean ± 95% confidence interval over the test set.

**In-domain**

| Method | Simple MSS | Simple wMFCC | Simple SOT | Simple RMS | Full MSS | Full wMFCC | Full SOT | Full RMS |
|---|---|---|---|---|---|---|---|---|
| CNF (Param2Tok) | 3.18 ± 0.06 | 5.57 ± 0.06 | 0.042 | 0.948 | 6.13 ± 0.09 | 9.63 ± 0.08 | 0.086 | 0.939 |
| CNF (MLP) | 3.53 ± 0.06 | 6.02 ± 0.07 | 0.045 | 0.932 | 7.35 ± 0.11 | 11.01 ± 0.09 | 0.095 | 0.924 |
| AST regression | 6.51 ± 0.10 | 9.11 ± 0.09 | 0.076 | 0.738 | 14.73 ± 0.14 | 14.42 ± 0.11 | 0.136 | 0.804 |
| VAE + RealNVP | 26.23 ± 0.14 | 15.80 ± 0.10 | 0.184 | 0.595 | 28.86 ± 0.19 | 18.61 ± 0.12 | 0.178 | 0.703 |

**Out-of-domain (models trained on Surge Full)**

| Method | NSynth MSS | NSynth wMFCC | NSynth SOT | NSynth RMS | FSD50K MSS | FSD50K wMFCC | FSD50K SOT | FSD50K RMS |
|---|---|---|---|---|---|---|---|---|
| CNF (Param2Tok) | 11.04 ± 0.28 | 19.71 ± 0.24 | 0.158 | 0.834 | 15.40 ± 0.17 | 17.25 ± 0.12 | 0.168 | 0.680 |
| CNF (MLP) | 13.51 ± 0.32 | 21.09 ± 0.23 | 0.175 | 0.840 | 16.96 ± 0.18 | 17.83 ± 0.12 | 0.183 | 0.710 |
| AST regression | 24.04 ± 0.30 | 28.62 ± 0.17 | 0.224 | 0.755 | 19.09 ± 0.16 | 21.35 ± 0.14 | 0.187 | 0.682 |
| VAE + RealNVP | 35.29 ± 0.26 | 23.50 ± 0.14 | 0.266 | 0.689 | 25.06 ± 0.20 | 21.24 ± 0.12 | 0.247 | 0.681 |

Reading:

- Going generative is the big win: even the non-equivariant flow beats regression by a wide margin.
- Equivariance adds a further gain, larger on Surge Full (MSS 7.35 → 6.13) than on Simple (3.53 → 3.18).
- On real audio every model degrades, but the ranking is preserved.

## Limitations stated by the authors

- Inversion only: the target is assumed to come from the synth. General sound matching is left to future work.
- No experiment isolating conditional or approximate symmetries, and no guarantee that Param2Tok finds the symmetries.
- Param2Tok initialisation and regularisation were found by trial; ablations are promised for a later paper.
- Parameter scaling is known to matter and was not studied.

## Follow-ups in 2026

### Hayes — joint distribution flow matching (Sept 2026)

*Off-manifold robustness in synthesizer inversion with joint distribution flow matching.* <https://arxiv.org/abs/2609.29320>

- Models audio and parameters jointly in one shared transformer, with an independent noise level per modality. Unpaired real recordings can then train the audio side with no parameter labels.
- Data changes: effects disabled, 3 s clips, rendered online during training, samples below -60 dBFS rejected, non-deterministic modulators (e.g. Sample & Hold) disabled. 617,016 real one-shots are used as unpaired audio.
- Training: 1.5M steps. Sampling: 20 Euler steps.

| Surge XT | Synth audio MSS | Synth audio wMFCC | Real audio MSS | Real audio wMFCC |
|---|---|---|---|---|
| Joint flow (JDF) | 6.30 | 7.96 | 7.68 | 9.37 |
| Joint flow + real audio (JDF-A) | 6.61 | 8.57 | 7.69 | 9.34 |
| 2025-style conditional baseline | 10.38 | 12.73 | 15.50 | 14.91 |

- On real audio the MSS error roughly halves against the 2025-style model (15.50 → 7.68), and degrades only slightly from synth audio (6.30 → 7.68).
- Adding the real recordings made almost no difference; the joint formulation itself does the work.
- Slightly noising the reference audio at inference (noise level near 0.1) gives the best real-audio matches.
- Also works on Dexed with all 32 FM algorithms predicted.
- No listening test; the author names human evaluation and failure-mode analysis as missing.

These numbers are not comparable with the 2025 table: the dataset, clip length and effect setup differ.

### Hayes, Tian, Lattner — Synth-JEPA (Sept 2026)

*Synth-JEPA: Joint Embedding Prediction for Renderer-Free Synthesizer Parameter Search.* <https://arxiv.org/abs/2609.31024>

- Learns audio and parameter embeddings that predict each other, then searches parameters against the target's embedding without rendering any candidate.
- Search: half the budget on differential evolution (JADE, population 32), then gradient descent on the 8 best candidates. Budget 2048 evaluations.
- Surge XT with 139 active parameters, no effects, 3 s clips. 53M-parameter model, 1M steps, batch 64.

| Method | In-domain MSS | In-domain CLAP | NSynth MSS | FSD50K MSS |
|---|---|---|---|---|
| Synth-JEPA | 8.44 | 0.793 | 10.25 | 13.59 |
| Flow matching (2025 method) | 12.75 | 0.707 | 16.67 | 17.94 |
| AST regression | 17.94 | 0.499 | 28.06 | 21.48 |
| Search with renders, log-mel distance | 15.86 | 0.553 | 17.81 | 14.55 |

- Listeners preferred Synth-JEPA in 85.1% of pairwise trials (18 listeners, 16 targets).
- Flow matching saturates after about 16 solver steps, while search keeps improving with more budget.
- Rendering several candidates and keeping the closest improves both methods, flow matching most steeply.

### Other groups

- **DDSynth-RL** (Wu et al., ISMIR 2026, <https://arxiv.org/abs/2608.03032>): masked discrete diffusion over parameters on Dexed, then reinforcement-learning fine-tuning with rewards from rendered audio. The fine-tuning improves out-of-domain matching.
- **AutoSynth** (Wu et al., Oct 2026, <https://arxiv.org/abs/2610.10774>): autoregressive model over one sequence holding MIDI events, parameters and variable-length modulation routes, for the Helm synth.
  - Training data: 2 million 5-second pairs, 90% from perturbing the 274 factory presets, played as single notes and chords.
  - Then reinforcement-learning fine-tuning with a mixed audio reward; supports text input through a text-to-audio model.
  - It is the only work here that predicts the notes and the mod matrix together with the patch, though not long melodies.

## What this means for matching a rendered MIDI track

- **The published Surge XT models expect one isolated note.** To use them on a track, cut out a single clean note using the MIDI, ideally one with no overlap and a full release tail.
- **Knowing the MIDI is an advantage none of these papers uses.** They all predict pitch and timing; a model conditioned on the known notes would have an easier problem.
- **Sample several patches and keep the best render.** Synth-JEPA's best-of-k result shows the flow's distribution contains good solutions that one sample often misses, and with the MIDI in hand each candidate can be rendered against the whole phrase.
- **For targets not made in Surge, use the 2026 recipe**: joint flow matching or embedding search, with slight noising of the reference.
- **The mod matrix and free effect chains remain unsolved for Surge XT.** AutoSynth's sequence representation is the closest existing answer, on a simpler synth.
- **Preset-perturbation data and random-sampling data are two camps.** Hayes samples uniformly for the symmetry argument; AutoSynth perturbs presets to stay near musical sounds. For a practical tool the second gives more usable patches.
