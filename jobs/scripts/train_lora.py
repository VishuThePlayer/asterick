"""LoRA fine-tune an open model on Asterick's exported runs (OpenAI chat format with tools).

Usage (on a GPU box / Colab):
  pip install unsloth trl datasets
  python scripts/train_lora.py --data asterick-train.jsonl --base unsloth/Qwen2.5-7B-Instruct --out asterick-lora

Writes a LoRA adapter to --out and a q4_k_m GGUF + Ollama Modelfile to --out-gguf.
"""
import argparse
import json

from datasets import Dataset
from trl import SFTConfig, SFTTrainer
from unsloth import FastLanguageModel


def load_rows(path: str):
    rows = []
    with open(path, encoding="utf-8") as handle:
        for line in handle:
            line = line.strip()
            if not line:
                continue
            row = json.loads(line)
            # Tool-call arguments must be JSON strings for most chat templates.
            for message in row["messages"]:
                for call in message.get("tool_calls") or []:
                    if not isinstance(call["function"].get("arguments"), str):
                        call["function"]["arguments"] = json.dumps(call["function"]["arguments"])
            rows.append(row)
    return rows


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--data", required=True)
    parser.add_argument("--base", default="unsloth/Qwen2.5-7B-Instruct")
    parser.add_argument("--out", default="asterick-lora")
    parser.add_argument("--out-gguf", default="asterick-lora-gguf")
    parser.add_argument("--epochs", type=float, default=2)
    parser.add_argument("--max-seq", type=int, default=8192)
    parser.add_argument("--rank", type=int, default=16)
    args = parser.parse_args()

    model, tokenizer = FastLanguageModel.from_pretrained(args.base, max_seq_length=args.max_seq, load_in_4bit=True)
    model = FastLanguageModel.get_peft_model(
        model, r=args.rank, lora_alpha=args.rank * 2, lora_dropout=0,
        target_modules=["q_proj", "k_proj", "v_proj", "o_proj", "gate_proj", "up_proj", "down_proj"],
        use_gradient_checkpointing="unsloth",
    )

    rows = load_rows(args.data)
    if len(rows) < 20:
        print(f"Only {len(rows)} rated-good runs; collect more before training (aim for 200+).")

    def render(row):
        return {"text": tokenizer.apply_chat_template(row["messages"], tools=row.get("tools"), tokenize=False)}

    dataset = Dataset.from_list(rows).map(render, remove_columns=["messages", "tools"])
    trainer = SFTTrainer(
        model=model, tokenizer=tokenizer, train_dataset=dataset,
        args=SFTConfig(output_dir=args.out, num_train_epochs=args.epochs, per_device_train_batch_size=1,
                       gradient_accumulation_steps=8, learning_rate=2e-4, logging_steps=5, max_seq_length=args.max_seq,
                       dataset_text_field="text", save_strategy="epoch", report_to=[]),
    )
    trainer.train()
    model.save_pretrained(args.out)
    tokenizer.save_pretrained(args.out)
    model.save_pretrained_gguf(args.out_gguf, tokenizer, quantization_method="q4_k_m")
    print(f"Adapter: {args.out}\nGGUF + Modelfile: {args.out_gguf} (then: ollama create asterick -f {args.out_gguf}/Modelfile)")


if __name__ == "__main__":
    main()
