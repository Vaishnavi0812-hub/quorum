"""Shared tool machinery for every business domain.

A domain exposes a registry of typed tools. Each tool declares whether it reads
or writes, and a small JSON-schema subset for its arguments. Malformed or
unknown calls are refused here, before any business code runs.
"""

from __future__ import annotations

import json
from dataclasses import dataclass
from typing import Any, Awaitable, Callable

READ, WRITE = "read", "write"


class ToolError(ValueError):
    """A business-rule rejection, reported back to the agent as data."""


class ScopeError(PermissionError):
    """Attempt to read or modify data outside the authenticated customer."""


def _type_name(schema: dict) -> str:
    t = schema["type"]
    if t == "array":
        return f"list[{_type_name(schema['items'])}]"
    if t == "object":
        inner = ", ".join(f"{k}: {_type_name(v)}" for k, v in schema["properties"].items())
        return "{" + inner + "}"
    if "enum" in schema:
        return "|".join(f"'{e}'" for e in schema["enum"])
    return {"string": "str", "integer": "int", "number": "float"}.get(t, t)


def check_value(value: Any, schema: dict, where: str) -> None:
    t = schema["type"]
    if t == "string":
        if not isinstance(value, str):
            raise ToolError(f"{where} must be a string")
        if "enum" in schema and value not in schema["enum"]:
            raise ToolError(f"{where} must be one of {schema['enum']}")
    elif t == "integer":
        if isinstance(value, bool) or not isinstance(value, int):
            raise ToolError(f"{where} must be an integer")
        if value < schema.get("minimum", -10**12):
            raise ToolError(f"{where} must be >= {schema['minimum']}")
    elif t == "number":
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            raise ToolError(f"{where} must be a number")
    elif t == "array":
        if not isinstance(value, list):
            raise ToolError(f"{where} must be a list")
        for i, item in enumerate(value):
            check_value(item, schema["items"], f"{where}[{i}]")
    elif t == "object":
        if not isinstance(value, dict):
            raise ToolError(f"{where} must be an object")
        props = schema["properties"]
        unknown, missing = set(value) - set(props), set(props) - set(value)
        if unknown or missing:
            raise ToolError(f"{where}: missing {sorted(missing)} unknown {sorted(unknown)}")
        for k, sub in props.items():
            check_value(value[k], sub, f"{where}.{k}")
    else:  # pragma: no cover - schema authoring error
        raise ToolError(f"{where}: unsupported schema type {t}")


@dataclass(frozen=True)
class ToolSpec:
    name: str
    kind: str
    fn: Callable[..., Awaitable[Any]]
    params: dict[str, dict]
    description: str

    def validate(self, args: Any) -> dict:
        if not isinstance(args, dict):
            raise ToolError(f"{self.name}: arguments must be an object")
        unknown = set(args) - set(self.params)
        missing = set(self.params) - set(args)
        if unknown or missing:
            raise ToolError(f"{self.name}: missing {sorted(missing)} unknown {sorted(unknown)}")
        for key, schema in self.params.items():
            check_value(args[key], schema, f"{self.name}.{key}")
        return args

    def signature(self) -> str:
        args = ", ".join(f"{k}: {_type_name(v)}" for k, v in self.params.items())
        return f"{self.name}({args}) [{self.kind}] - {self.description}"


async def run_registered(tools: dict[str, ToolSpec], ctx: Any, name: str, args: Any) -> Any:
    spec = tools.get(name)
    if spec is None:
        raise ToolError(f"Unknown tool '{name}'")
    return await spec.fn(ctx, **spec.validate(args))


def compact_json(value: Any) -> str:
    return json.dumps(value, separators=(",", ":"), sort_keys=True)


async def calculate(ctx: Any, expression: str) -> str:
    if not expression or not all(c in "0123456789+-*/(). " for c in expression):
        raise ToolError("Invalid characters in expression")
    try:
        return str(round(float(eval(expression, {"__builtins__": {}}, {})), 2))  # noqa: S307 - charset-restricted
    except Exception as exc:
        raise ToolError(f"Cannot evaluate: {exc}")
