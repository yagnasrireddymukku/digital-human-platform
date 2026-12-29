"""A faster OmniVoice decoding loop for one sentence at a time on a processor.

Same steps and scoring as OmniVoice's own `_generate_iterative`, with
two savings: the fixed part of the input (reference clip and text) is processed
once and then reused, and the guided and unguided passes run side by side.
"""
import math

import torch
from omnivoice.models.omnivoice import _get_time_steps, _gumbel_sample
from transformers import DynamicCache


def before_step():
    """Replaced by the voice server, to stop early when the caller interrupts."""


def generate_iterative(self, task, config):
    return [_one(self, task, i, config) for i in range(task.batch_size)]


def _logits(self, hidden):
    batch, length, _ = hidden.shape
    return self.audio_heads(hidden).view(
        batch, length, self.config.num_audio_codebook, self.config.audio_vocab_size
    ).permute(0, 2, 1, 3)


def _first_run(self, ids, audio_mask, length):
    """Processes the whole input. Returns both passes' outputs and the cache of the fixed part."""
    total = ids.size(-1)
    cache = DynamicCache()
    guided = self.llm(
        inputs_embeds=self._prepare_embed_inputs(ids, audio_mask),
        # Every position sees every other one, unlike in a chat model.
        attention_mask=torch.ones(1, 1, total, total, dtype=torch.bool),
        position_ids=torch.arange(total)[None],
        past_key_values=cache, use_cache=True, return_dict=True,
    )[0][:, -length:]
    unguided = self.llm(
        inputs_embeds=self._prepare_embed_inputs(ids[..., -length:], audio_mask[..., -length:]),
        attention_mask=torch.ones(1, 1, length, length, dtype=torch.bool),
        position_ids=torch.arange(length)[None],
        use_cache=False, return_dict=True,
    )[0]
    cache.crop(-length)
    cache.batch_repeat_interleave(2)
    return guided, unguided, cache


def _next_run(self, tokens, target_mask, cache, fixed):
    """Both passes side by side: on a processor, two short inputs cost little more than one."""
    length = tokens.size(-1)
    mask = torch.ones(2, 1, length, fixed + length, dtype=torch.bool)
    mask[1, :, :, :fixed] = False  # The unguided pass must not see the text or the sample.
    guided, unguided = self.llm(
        inputs_embeds=self._prepare_embed_inputs(tokens, target_mask).expand(2, -1, -1),
        attention_mask=mask,
        position_ids=torch.stack([torch.arange(fixed, fixed + length), torch.arange(length)]),
        past_key_values=cache, use_cache=True, return_dict=True,
    )[0].split(1)
    cache.crop(-length)
    return guided, unguided


def _one(self, task, i, config):
    inputs = self._prepare_inference_inputs(
        task.texts[i], task.target_lens[i], task.ref_texts[i], task.ref_audio_tokens[i],
        task.langs[i], task.instructs[i], config.denoise,
    )
    ids, audio_mask = inputs["input_ids"], inputs["audio_mask"]
    length = task.target_lens[i]
    fixed = ids.size(-1) - length
    codebooks, blank = self.config.num_audio_codebook, self.config.audio_mask_id
    tokens = torch.full((1, codebooks, length), blank, dtype=torch.long)
    target_mask = audio_mask[..., -length:]
    layers = torch.arange(codebooks).view(1, -1, 1)
    times = _get_time_steps(t_start=0.0, t_end=1.0, num_step=config.num_step, t_shift=config.t_shift).tolist()
    total = left = length * codebooks
    cache = None

    for step in range(config.num_step):
        before_step()
        last = step == config.num_step - 1
        count = left if last else min(math.ceil(total * (times[step + 1] - times[step])), left)
        left -= count
        if count <= 0:
            continue
        if cache is None:
            guided, unguided, cache = _first_run(self, ids, audio_mask, length)
        else:
            guided, unguided = _next_run(self, tokens, target_mask, cache, fixed)

        predicted, scores = self._predict_tokens_with_scoring(_logits(self, guided), _logits(self, unguided), config)
        scores = scores - layers * config.layer_penalty_factor
        if config.position_temperature > 0:
            scores = _gumbel_sample(scores, config.position_temperature)
        scores = scores.masked_fill(tokens != blank, -float("inf"))
        chosen = torch.topk(scores.flatten(), count).indices
        flat = tokens.flatten()
        flat[chosen] = predicted.flatten()[chosen]
        tokens = flat.view(1, codebooks, length)
    return tokens[0]
