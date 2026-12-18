"""Create an offline-only, Chinese/mixed-English MeloTTS runtime copy."""
from pathlib import Path
import shutil

ROOT = Path(__file__).resolve().parent
SOURCE = ROOT / "source-pinned" / "MeloTTS-209145371cff8fc3bd60d7be902ea69cbdb7965a" / "melo"
TARGET = ROOT / "runtime" / "melo"

if not (SOURCE / "api.py").is_file():
    raise SystemExit(f"Pinned MeloTTS source not found: {SOURCE}")
if TARGET.exists():
    shutil.rmtree(TARGET)
shutil.copytree(SOURCE, TARGET)

def replace_file(relative: str, content: str) -> None:
    (TARGET / relative).write_text(content, encoding="utf-8")

replace_file("text/cleaner.py", '''from . import chinese, chinese_mix
from . import cleaned_text_to_sequence
import copy

language_module_map = {"ZH": chinese, "ZH_MIX_EN": chinese_mix}

def clean_text(text, language):
    language_module = language_module_map[language]
    norm_text = language_module.text_normalize(text)
    phones, tones, word2ph = language_module.g2p(norm_text)
    return norm_text, phones, tones, word2ph

def clean_text_bert(text, language, device=None):
    language_module = language_module_map[language]
    norm_text = language_module.text_normalize(text)
    phones, tones, word2ph = language_module.g2p(norm_text)
    word2ph_bak = copy.deepcopy(word2ph)
    for i in range(len(word2ph)):
        word2ph[i] *= 2
    word2ph[0] += 1
    bert = language_module.get_bert_feature(norm_text, word2ph, device=device)
    return norm_text, phones, tones, word2ph_bak, bert

def text_to_sequence(text, language):
    norm_text, phones, tones, _ = clean_text(text, language)
    return cleaned_text_to_sequence(phones, tones, language)
''')

replace_file("text/__init__.py", '''from .symbols import *

_symbol_to_id = {s: i for i, s in enumerate(symbols)}

def cleaned_text_to_sequence(cleaned_text, tones, language, symbol_to_id=None):
    symbol_to_id_map = symbol_to_id if symbol_to_id else _symbol_to_id
    phones = [symbol_to_id_map[symbol] for symbol in cleaned_text]
    tone_start = language_tone_start_map[language]
    tones = [i + tone_start for i in tones]
    lang_id = language_id_map[language]
    return phones, tones, [lang_id for _ in phones]

def get_bert(norm_text, word2ph, language, device):
    if language in ("ZH", "ZH_MIX_EN"):
        from .chinese_mix import get_bert_feature
    else:
        raise ValueError("This local runtime only enables Chinese and mixed English speech.")
    return get_bert_feature(norm_text, word2ph, device)
''')

mix = TARGET / "text" / "chinese_mix.py"
mix_text = mix.read_text(encoding="utf-8")
old = "tokenizer = AutoTokenizer.from_pretrained(model_id)"
new = "tokenizer = AutoTokenizer.from_pretrained(os.environ['MELO_BERT_DIR'], local_files_only=True)"
if old not in mix_text:
    raise SystemExit("Unexpected upstream Chinese tokenizer initialization; refusing an unreviewed patch.")
mix.write_text(mix_text.replace(old, new), encoding="utf-8")

english = TARGET / "text" / "english.py"
english_text = english.read_text(encoding="utf-8")
english_text = english_text.replace("from .japanese import distribute_phone", '''def distribute_phone(n_phone, n_word):
    phones_per_word = [0] * n_word
    for _ in range(n_phone):
        phones_per_word[phones_per_word.index(min(phones_per_word))] += 1
    return phones_per_word''')
english_text = english_text.replace("from transformers import AutoTokenizer", "")
english_text = english_text.replace("tokenizer = AutoTokenizer.from_pretrained(model_id)", "tokenizer = None  # ZH_MIX_EN passes local multilingual tokens explicitly")
english_text = english_text.replace("tokenized = tokenizer.tokenize(text)", "raise RuntimeError('Standalone English tokenizer is disabled in the offline Chinese runtime.')")
english.write_text(english_text, encoding="utf-8")

bert = TARGET / "text" / "chinese_bert.py"
bert_text = bert.read_text(encoding="utf-8")
bert_text = bert_text.replace("import sys", "import sys\nimport os")
bert_text = bert_text.replace("AutoModelForMaskedLM.from_pretrained(\n            model_id\n        )", "AutoModelForMaskedLM.from_pretrained(\n            os.environ['MELO_BERT_DIR'], local_files_only=True\n        )")
bert_text = bert_text.replace("AutoTokenizer.from_pretrained(model_id)", "AutoTokenizer.from_pretrained(os.environ['MELO_BERT_DIR'], local_files_only=True)")
if "local_files_only=True" not in bert_text:
    raise SystemExit("Unexpected upstream BERT loader; refusing an unreviewed patch.")
bert.write_text(bert_text, encoding="utf-8")

print(f"Offline Chinese MeloTTS runtime prepared at {TARGET}")
