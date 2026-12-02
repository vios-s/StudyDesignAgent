import json
import logging
import logging.handlers
import openai
import os
import re
import threading
import time
from contextlib import contextmanager
from typing import List, Dict, Any
import sys

logger = logging.getLogger("study_design_agent")


_SECRET_PARAM_RE = re.compile(r"(?i)\b(api_?key|email|mailto)=[^&\s'\")]+")


def redact_secrets(message: Any) -> str:
    """Mask API keys and e-mail addresses in a message. A requests error quotes the full request URL,
    so printing it would write the key of a key-in-URL API (NCBI, Springer, UMLS) into the run log."""
    return _SECRET_PARAM_RE.sub(r"\1=***", str(message))


def json_array_slice(text: str) -> list:
    """Extract the first well-formed JSON array from text; brackets inside strings and text
    around the array (prose, a second JSON block) are handled. Returns [] if there is none.
    """
    decoder = json.JSONDecoder()
    start = text.find('[')
    while start != -1:
        try:
            value, _ = decoder.raw_decode(text, start)
        except ValueError:
            value = None
        if isinstance(value, list):
            return value
        start = text.find('[', start + 1)
    return []

def json_slice(text: str) -> Dict[str, Any]:
    s, e = text.find("{"), text.rfind("}")
    if s != -1 and e != -1 and e > s:
        try:
            return json.loads(text[s:e+1])
        except Exception:
            return {}
    return {}


# ─────────────────────────────────────────────────────────────────────────────
# LLM provider
# ─────────────────────────────────────────────────────────────────────────────
# Models are named as on OpenRouter ("openai/gpt-5.4") and run there by default.
# LLM_PROVIDER=elm sends the same models to the ELM gateway instead.

OPENROUTER_URL = "https://openrouter.ai/api/v1"
ELM_URL = "https://elm.edina.ac.uk/api/v1"
ELM_MAX_COMPLETION_TOKENS = 128000
LLM_PROVIDERS = ("openrouter", "elm")


def llm_provider() -> str:
    """The provider the LLM_PROVIDER environment variable selects (default: openrouter)."""
    provider = (os.getenv("LLM_PROVIDER") or "openrouter").strip().lower()
    if provider not in LLM_PROVIDERS:
        raise ValueError(f"LLM_PROVIDER={provider!r}; expected one of {LLM_PROVIDERS}")
    return provider


def create_model(model_type: str, model_config_dict: Dict[str, Any], model_platform=None):
    """A CAMEL model on the selected provider. model_type is the OpenRouter name of the model; model_platform
    (default OPENAI_COMPATIBLE_MODEL) applies on OpenRouter."""
    from camel.models import ModelFactory
    from camel.types import ModelPlatformType
    if llm_provider() == "elm":
        return _create_elm_model(model_type, model_config_dict)
    return ModelFactory.create(
        model_platform=model_platform or ModelPlatformType.OPENAI_COMPATIBLE_MODEL,
        model_type=model_type,
        url=OPENROUTER_URL,
        api_key=os.getenv("OPENROUTER_API_KEY"),
        model_config_dict=model_config_dict,
    )


def _create_elm_model(model_type: str, model_config_dict: Dict[str, Any]):
    """ELM serves OpenAI's models under OpenAI's names through an OpenAI-compatible API. It takes
    max_completion_tokens (at most 128,000) instead of max_tokens and rate-limits, so its clients retry more."""
    from camel.models import ModelFactory
    from camel.types import ModelPlatformType
    config = dict(model_config_dict)
    if "max_tokens" in config:
        config["max_completion_tokens"] = min(int(config.pop("max_tokens")), ELM_MAX_COMPLETION_TOKENS)
    model = ModelFactory.create(
        model_platform=ModelPlatformType.OPENAI_COMPATIBLE_MODEL,
        model_type=model_type.removeprefix("openai/"),
        url=ELM_URL,
        api_key=os.getenv("OPENAI_API_KEY"),
        model_config_dict=config,
    )
    for client in ("_client", "_async_client"):
        if getattr(model, client, None) is not None:
            getattr(model, client).max_retries = 10
    return model


def start_run_log(save_folder: str, settings: Dict[str, Any] = None) -> str:
    """
    Copy everything written to stdout/stderr into {save_folder}/run_{timestamp}.log while
    still showing it in the terminal. The copy is made at the file-descriptor level, so the
    output of spawned worker processes (full-text screening) is captured too. The log starts
    with the git commit and the run settings, so each result folder records which code and
    configuration produced it.
    """
    import atexit
    import os
    import subprocess
    import threading
    from datetime import datetime

    save_folder = save_folder or "."
    os.makedirs(save_folder, exist_ok=True)
    log_path = os.path.join(save_folder, f"run_{datetime.now().strftime('%Y-%m-%d-%H-%M-%S')}.log")
    log_file = open(log_path, "ab", buffering=0)

    sys.stdout.flush()
    sys.stderr.flush()
    # stdout and stderr share one pipe, so the log keeps the order seen in the terminal
    saved = {fd: os.dup(fd) for fd in (1, 2)}
    read_end, write_end = os.pipe()
    for fd in (1, 2):
        os.dup2(write_end, fd)
    os.close(write_end)

    def pump() -> None:
        while chunk := os.read(read_end, 65536):
            os.write(saved[1], chunk)
            log_file.write(chunk)
        os.close(read_end)

    thread = threading.Thread(target=pump, daemon=True)
    thread.start()
    # stdout is now a pipe, which Python would block-buffer; keep the terminal live
    sys.stdout.reconfigure(line_buffering=True)

    def stop() -> None:
        sys.stdout.flush()
        sys.stderr.flush()
        for fd, original in saved.items():
            os.dup2(original, fd)  # closes the pipe's write ends, so the pump reaches EOF
        thread.join(timeout=5)
        log_file.close()

    atexit.register(stop)

    repo = os.path.dirname(os.path.abspath(__file__))
    git = lambda *args: subprocess.run(["git", *args], cwd=repo, capture_output=True, text=True).stdout.strip()
    commit = git("rev-parse", "--short", "HEAD") or "unknown"
    dirty = bool(git("status", "--porcelain", "--untracked-files=no"))
    print(f"Run log      : {log_path}")
    print(f"Started      : {datetime.now().isoformat(timespec='seconds')}")
    print(f"Git commit   : {commit}{' (with uncommitted changes)' if dirty else ''}")
    print(f"LLM provider : {llm_provider()}")
    for key, value in (settings or {}).items():
        print(f"{key:<13}: {value}")

    # Run time, LLM usage and API spend are summarised at the end of the log. Registered after
    # stop(), so it runs first at exit while the log still captures the output.
    install_usage_meter()
    started, spend_at_start = time.monotonic(), provider_spend()
    if spend_at_start:
        print(f"API spend    : {spend_at_start['usage']:.4f} USD so far on this OpenRouter key "
              f"(limit {spend_at_start.get('limit') or 'none'})")
    atexit.register(print_usage_summary, started, spend_at_start)
    return log_path


# ─────────────────────────────────────────────────────────────────────────────
# LLM usage and run time
# ─────────────────────────────────────────────────────────────────────────────
# Every chat and embedding call goes through the OpenAI SDK (CAMEL agents included), so the
# responses are metered there: calls and tokens per model, for the whole run and per step.

USAGE_FIELDS = ("calls", "input_tokens", "cached_input_tokens", "output_tokens", "reasoning_tokens")
_usage: Dict[str, Dict[str, int]] = {}
_usage_lock = threading.Lock()
_steps: List[Dict[str, Any]] = []
_meter_installed = False


def merge_usage(usage: Dict[str, Dict[str, int]]) -> None:
    """Add usage counted elsewhere (e.g. in a worker process) to this process's totals."""
    with _usage_lock:
        for model, row in (usage or {}).items():
            total = _usage.setdefault(model, dict.fromkeys(USAGE_FIELDS, 0))
            for field in USAGE_FIELDS:
                total[field] += int(row.get(field, 0) or 0)


def usage_snapshot() -> Dict[str, Dict[str, int]]:
    with _usage_lock:
        return {model: dict(row) for model, row in _usage.items()}


def _record_usage(model: Any, response: Any) -> None:
    usage = getattr(response, "usage", None)
    if usage is None:
        return
    details_in = getattr(usage, "prompt_tokens_details", None)
    details_out = getattr(usage, "completion_tokens_details", None)
    merge_usage({str(getattr(response, "model", None) or model or "unknown"): {
        "calls": 1,
        "input_tokens": getattr(usage, "prompt_tokens", 0),
        "cached_input_tokens": getattr(details_in, "cached_tokens", 0),
        "output_tokens": getattr(usage, "completion_tokens", 0),
        "reasoning_tokens": getattr(details_out, "reasoning_tokens", 0),
    }})


def install_usage_meter() -> None:
    """Meter every chat-completion and embedding call made through the OpenAI SDK in this process."""
    global _meter_installed
    if _meter_installed:
        return
    import functools
    from openai.resources.chat.completions import AsyncCompletions, Completions
    from openai.resources.embeddings import AsyncEmbeddings, Embeddings

    def metered(fn):
        @functools.wraps(fn)
        def wrapper(self, *args, **kwargs):
            response = fn(self, *args, **kwargs)
            _record_usage(kwargs.get("model"), response)
            return response
        return wrapper

    def metered_async(fn):
        @functools.wraps(fn)
        async def wrapper(self, *args, **kwargs):
            response = await fn(self, *args, **kwargs)
            _record_usage(kwargs.get("model"), response)
            return response
        return wrapper

    for cls, wrap in ((Completions, metered), (Embeddings, metered),
                      (AsyncCompletions, metered_async), (AsyncEmbeddings, metered_async)):
        for name in ("create", "parse"):
            if hasattr(cls, name):
                setattr(cls, name, wrap(getattr(cls, name)))
    _meter_installed = True


def provider_spend() -> Dict[str, Any] | None:
    """The OpenRouter key's spend so far ({"usage": USD, "limit": USD or None}), or None if it
    cannot be read or the models do not run on OpenRouter."""
    key = os.getenv("OPENROUTER_API_KEY")
    if not key or llm_provider() != "openrouter":
        return None
    try:
        import requests
        r = requests.get("https://openrouter.ai/api/v1/key", timeout=10, headers={"Authorization": f"Bearer {key}"})
        data = (r.json() or {}).get("data") if r.ok else None
        if isinstance(data, dict) and data.get("usage") is not None:
            return {"usage": float(data["usage"]), "limit": data.get("limit")}
    except Exception:
        pass
    return None


def _format_duration(seconds: float) -> str:
    seconds = int(round(seconds))
    return f"{seconds // 3600}h{seconds % 3600 // 60:02d}m{seconds % 60:02d}s"


def _format_usage(usage: Dict[str, Dict[str, int]]) -> str:
    total = {f: sum(row.get(f, 0) for row in usage.values()) for f in USAGE_FIELDS}
    return (f"{total['input_tokens'] + total['output_tokens']:,} tokens "
            f"(input {total['input_tokens']:,}, output {total['output_tokens']:,}), {total['calls']} LLM calls")


@contextmanager
def step_meter(name: str):
    """Time one pipeline step and count the LLM calls and tokens it uses; printed when it ends."""
    start, before = time.monotonic(), usage_snapshot()
    try:
        yield
    finally:
        after = usage_snapshot()
        used = {model: {f: row.get(f, 0) - before.get(model, {}).get(f, 0) for f in USAGE_FIELDS}
                for model, row in after.items()}
        used = {model: row for model, row in used.items() if row["calls"]}
        elapsed = time.monotonic() - start
        _steps.append({"step": name, "seconds": elapsed, "usage": used})
        print(f"[Usage] {name}: {_format_duration(elapsed)}, {_format_usage(used)}")


def print_usage_summary(started: float, spend_at_start: Dict[str, Any] | None = None) -> None:
    """Run time per step and in total, LLM calls and tokens per model, and the API spend of the run."""
    print(f"\n{'=' * 70}\nRUN TIME AND LLM USAGE\n{'=' * 70}")
    print(f"Total time  : {_format_duration(time.monotonic() - started)}")
    print(f"Total tokens: {_format_usage(usage_snapshot())}")
    for step in _steps:
        print(f"  {step['step']:<36} {_format_duration(step['seconds']):>10}   {_format_usage(step['usage'])}")
    print("By model:")
    for model, row in sorted(usage_snapshot().items()):
        print(f"  {model:<24} {row['calls']:>6} calls   input {row['input_tokens']:,} "
              f"(cached {row['cached_input_tokens']:,})   output {row['output_tokens']:,} "
              f"(reasoning {row['reasoning_tokens']:,})")
    spend = provider_spend()
    if spend_at_start and spend:
        print(f"API spend   : {spend['usage'] - spend_at_start['usage']:.4f} USD in this run "
              f"(OpenRouter key total {spend['usage']:.4f} USD; spend made by other runs on the same key "
              f"at the same time is included)")


def set_up_log():
    import os
    from datetime import datetime

    log_dir = os.path.join(os.path.dirname(os.path.abspath(__file__)), "logs")
    os.makedirs(log_dir, exist_ok=True)

    timestamp = datetime.now().strftime("%Y-%m-%d-%H-%M-%S")
    formatter = logging.Formatter(
        "%(asctime)s | %(levelname)-8s | %(name)s:%(funcName)s:%(lineno)d - %(message)s",
        datefmt="%Y-%m-%d %H:%M:%S",
    )

    root_logger = logging.getLogger()
    root_logger.setLevel(logging.DEBUG)

    # Drop handlers installed by logging.basicConfig() at import time (camel.logger does this):
    # unfiltered, they would echo every third-party DEBUG/INFO record to the console.
    for handler in list(root_logger.handlers):
        root_logger.removeHandler(handler)

    # Silence noisy third-party libraries — only WARNING+ from them
    for lib in ("camel", "openai", "httpcore", "httpx", "urllib3", "requests",
                "rquest", "primp", "duckduckgo_search"):
        logging.getLogger(lib).setLevel(logging.WARNING)

    # Console handler for root (WARNING+ only, catches third-party warnings/errors)
    console_handler = logging.StreamHandler(sys.stderr)
    console_handler.setLevel(logging.WARNING)
    console_handler.setFormatter(formatter)
    root_logger.addHandler(console_handler)

    # Dedicated INFO console handler for our own logger only; WARNING+ already reaches the root console handler
    own_logger = logging.getLogger("study_design_agent")
    own_console = logging.StreamHandler(sys.stderr)
    own_console.setLevel(logging.INFO)
    own_console.addFilter(lambda record: record.levelno < logging.WARNING)
    own_console.setFormatter(formatter)
    own_logger.addHandler(own_console)
    own_logger.propagate = True  # let messages reach root's file/error handlers too

    # Workflow file handler (daily rotation, keep 30 days)
    workflow_path = os.path.join(log_dir, f"workflow_{timestamp}.log")
    file_handler = logging.handlers.TimedRotatingFileHandler(
        workflow_path, when="midnight", backupCount=30, encoding="utf-8"
    )
    file_handler.setLevel(logging.DEBUG)
    file_handler.setFormatter(formatter)
    root_logger.addHandler(file_handler)

    # Error-only file handler
    error_path = os.path.join(log_dir, f"errors_{timestamp}.log")
    error_handler = logging.handlers.TimedRotatingFileHandler(
        error_path, when="midnight", backupCount=30, encoding="utf-8"
    )
    error_handler.setLevel(logging.ERROR)
    error_handler.setFormatter(formatter)
    root_logger.addHandler(error_handler)


def parse_peco_json(peco_json_str: str) -> Dict[str, Any]:
    """
    Parse PECO elements from JSON string

    Args:
        peco_json_str: JSON string containing PECO elements

    Returns:
        Dictionary with population, exposure, comparison, outcome keys
    """
    try:
        peco_elements = json.loads(peco_json_str)
        return peco_elements
    except json.JSONDecodeError as e:
        raise ValueError(f"Invalid PECO elements JSON: {e}")

def extract_peco_values(peco_elements: Dict[str, Any]) -> Dict[str, str]:
    """
    Extract string values from structured PECO elements

    Args:
        peco_elements: Dictionary with population, exposure, comparison, outcome lists

    Returns:
        Dictionary with flattened string values for each PECO element
    """
    # raw_term is shown (legacy fallback: term). Atomic items split from one phrase share a
    # raw_term, so repeats are dropped.
    def extract_terms(items: list) -> list:
        result = []
        for item in items:
            if item.get("raw_term") is not None:
                result.append(item["raw_term"])
            elif item.get("term") is not None:
                result.append(item["term"])
        return list(dict.fromkeys(result))

    pop_terms = extract_terms(peco_elements.get("population", []))
    population = ", ".join(pop_terms) if pop_terms else "any population"

    int_terms = extract_terms(peco_elements.get("exposure", []))
    exposure = ", ".join(int_terms) if int_terms else ""

    comp_terms = extract_terms(peco_elements.get("comparison", []))
    comparison = ", ".join(comp_terms) if comp_terms else "no specific comparison"

    out_terms = extract_terms(peco_elements.get("outcome", []))
    outcome = ", ".join(out_terms) if out_terms else ""

    return {
        "population": population,
        "exposure": exposure,
        "comparison": comparison,
        "outcome": outcome
    }


_DOI_PREFIX_MAP = {
    "10.1016": "elsevier",   # ScienceDirect
    "10.1053": "elsevier",   # e.g. Journal of Thoracic and Cardiovascular Surgery
    "10.1006": "elsevier",
    "10.1378": "elsevier",   # Chest
    "10.1002": "wiley",      # Wiley Online Library
    "10.1111": "wiley",
    "10.1161": "wiley",      # AHA journals via Wiley
    "10.1038": "springer",   # Nature portfolio
    "10.1007": "springer",   # Springer
    "10.1186": "springer",   # BioMed Central (OA)
    "10.1371": "plos",       # PLOS journals
    "10.1136": "bmj",        # BMJ journals
    "10.1056": "nejm",       # NEJM (no public API, will fall through)
    "10.15252": "embo",      # EMBO journals
}
 
def doi_publisher(doi):
    """Return a publisher hint from DOI prefix, or None."""
    if not doi:
        return None
    prefix = doi.split("/")[0] if "/" in doi else ""
    return _DOI_PREFIX_MAP.get(prefix)
