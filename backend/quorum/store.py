"""Copy-on-write forks of business state, with canonical state diffs.

Every resolver agent works in its own ``Fork``. A fork reads lazily from the
committed repository and records the version of every entity it reads (its
*read set*). Writes go to private copies (its *write set*). Nothing reaches the
real store until the arbiter commits one fork's write set, after validating
that no entity in the read or write set changed since the fork read it. That is
optimistic concurrency control with serializable validation.

``Fork.diff()`` turns the write set into a canonical, order-independent list
of changes. Two forks that reach the same end state produce byte-identical
diffs, and therefore identical fingerprints, however they got there.
"""

from __future__ import annotations

import copy
import hashlib
import json
from dataclasses import dataclass, field
from typing import Any, Protocol

Key = tuple[str, str]  # (kind, entity_id)


class EntityNotFound(LookupError):
    pass


class Repository(Protocol):
    """Read side of the committed store that forks read through."""

    async def get(self, kind: str, entity_id: str) -> tuple[dict, int] | None: ...

    async def find_user_by_email(self, email: str) -> list[str]: ...

    async def find_user_by_name_zip(self, first: str, last: str, zip_code: str) -> list[str]: ...

    async def list_kind(self, kind: str) -> list[tuple[str, dict]]: ...


def _norm(value: Any) -> Any:
    """Normalize values so semantically equal states serialize identically."""
    if isinstance(value, float):
        return round(value, 2)
    if isinstance(value, dict):
        return {k: _norm(v) for k, v in value.items()}
    if isinstance(value, list):
        return [_norm(v) for v in value]
    return value


def json_diff(before: Any, after: Any, path: str = "") -> list[dict]:
    """Structural diff as a list of {op, path, before, after} (JSON-pointer paths)."""
    before, after = _norm(before), _norm(after)
    if isinstance(before, dict) and isinstance(after, dict):
        out: list[dict] = []
        for k in sorted(set(before) | set(after)):
            p = f"{path}/{k}"
            if k not in before:
                out.append({"op": "add", "path": p, "before": None, "after": after[k]})
            elif k not in after:
                out.append({"op": "remove", "path": p, "before": before[k], "after": None})
            else:
                out.extend(json_diff(before[k], after[k], p))
        return out
    if isinstance(before, list) and isinstance(after, list):
        out = []
        for i in range(max(len(before), len(after))):
            p = f"{path}/{i}"
            if i >= len(before):
                out.append({"op": "add", "path": p, "before": None, "after": after[i]})
            elif i >= len(after):
                out.append({"op": "remove", "path": p, "before": before[i], "after": None})
            else:
                out.extend(json_diff(before[i], after[i], p))
        return out
    if before != after:
        return [{"op": "replace", "path": path, "before": before, "after": after}]
    return []


@dataclass
class EntityChange:
    kind: str
    entity_id: str
    changes: list[dict]

    def as_dict(self) -> dict:
        return {"kind": self.kind, "id": self.entity_id, "changes": self.changes}


def fingerprint_of(diff: list[EntityChange]) -> str:
    payload = json.dumps([d.as_dict() for d in diff], sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(payload.encode()).hexdigest()[:16]


EMPTY_FINGERPRINT = fingerprint_of([])


@dataclass
class Fork:
    repo: Repository
    label: str = "fork"
    read_versions: dict[Key, int] = field(default_factory=dict)
    base_docs: dict[Key, dict] = field(default_factory=dict)
    working: dict[Key, dict] = field(default_factory=dict)
    dirty: set[Key] = field(default_factory=set)

    async def _load(self, kind: str, entity_id: str) -> dict:
        key = (kind, entity_id)
        if key in self.working:
            if self.working[key] is None:
                raise EntityNotFound(f"{kind} {entity_id} not found")
            return self.working[key]
        row = await self.repo.get(kind, entity_id)
        if row is None:
            raise EntityNotFound(f"{kind} {entity_id} not found")
        doc, version = row
        self.read_versions[key] = version
        self.base_docs[key] = copy.deepcopy(doc)
        self.working[key] = copy.deepcopy(doc)
        return self.working[key]

    async def read(self, kind: str, entity_id: str) -> dict:
        """A defensive copy of the entity as this fork currently sees it."""
        return copy.deepcopy(await self._load(kind, entity_id))

    async def exists(self, kind: str, entity_id: str) -> bool:
        try:
            await self._load(kind, entity_id)
            return True
        except EntityNotFound:
            return False

    async def create(self, kind: str, entity_id: str, doc: dict) -> dict:
        """Stage a brand-new entity. Its read version is 0, so the commit inserts it and
        fails as stale if another commit created the same id first."""
        key = (kind, entity_id)
        if key in self.working or await self.repo.get(kind, entity_id) is not None:
            raise ValueError(f"{kind} {entity_id} already exists")
        self.read_versions[key] = 0
        self.base_docs[key] = None
        self.working[key] = copy.deepcopy(doc)
        self.dirty.add(key)
        return self.working[key]

    async def for_update(self, kind: str, entity_id: str) -> dict:
        """The fork's private mutable copy. Mutations stay inside the fork."""
        doc = await self._load(kind, entity_id)
        self.dirty.add((kind, entity_id))
        return doc

    def diff(self) -> list[EntityChange]:
        out = []
        for key in sorted(self.dirty):
            changes = json_diff(self.base_docs[key], self.working[key])
            if changes:
                out.append(EntityChange(key[0], key[1], changes))
        return out

    def fingerprint(self) -> str:
        return fingerprint_of(self.diff())

    def write_set(self) -> dict[Key, dict]:
        changed = {(d.kind, d.entity_id) for d in self.diff()}
        return {k: copy.deepcopy(self.working[k]) for k in changed}

    def touched_versions(self) -> dict[Key, int]:
        """Versions of everything read or written; validated at commit time."""
        return dict(self.read_versions)

    def spawn(self, label: str) -> "Fork":
        """A fresh fork over the same committed state (used to retry a plan)."""
        return Fork(self.repo, label=label)
