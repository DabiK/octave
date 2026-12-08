# LongBench v2 provenance

Dataset: Yushi Bai et al., *LongBench v2: Towards Deeper Understanding and Reasoning on Realistic Long-context Multitasks* (2024), https://arxiv.org/abs/2412.15204.

Source: https://huggingface.co/datasets/zai-org/LongBench-v2/tree/2b48e494f2c7a2f0af81aae178e05c7e1dde0fe9 . Dataset card declares Apache-2.0. Selected contexts, questions, choices and labels are unmodified; source materials retain their original attribution. See the dataset license copy beside this notice.

Official evaluation code (MIT): https://github.com/THUDM/LongBench/tree/2e00731f8d0bff23dc4325161044d0ed8af94c1e . `pred.py:54–64` extracts English “The correct answer is …” phrases after removing asterisks; `pred.py:105` compares prediction to gold, and `result.py:14–16` uses binary correctness, optionally replacing missing predictions by 0.25 in compensated mode.

Our external scorer preserves exact prediction/gold equality and uncompensated accuracy. It intentionally replaces the upstream phrase extractor with a whole-string letter contract, because our prompt requests one letter. It does not import the upstream model loop, permissive phrase parser or compensated mode. No upstream implementation code is copied into the executable scorer. The upstream MIT license is retained here for provenance and any future comparison. This file-agent pilot is an adaptation, not an official LongBench v2 score.
