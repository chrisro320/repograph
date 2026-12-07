import re
from typing import Any


def _type_matches(value: Any, expected: str) -> bool:
    if expected == "object":
        return isinstance(value, dict)
    if expected == "array":
        return isinstance(value, list)
    if expected == "string":
        return isinstance(value, str)
    if expected == "integer":
        return isinstance(value, int) and not isinstance(value, bool)
    if expected == "number":
        return isinstance(value, (int, float)) and not isinstance(value, bool)
    if expected == "boolean":
        return isinstance(value, bool)
    if expected == "null":
        return value is None
    return False


def is_valid_schema_object(schema: Any) -> tuple[bool, list[str]]:
    errors: list[str] = []
    if not isinstance(schema, dict):
        return False, ["schema must be an object"]
    if not any(k in schema for k in ("type", "oneOf", "anyOf", "enum", "const", "properties")):
        errors.append("schema must declare at least one constraint (type/oneOf/anyOf/enum/const/properties)")
    if "type" in schema:
        t = schema["type"]
        valid_types = {"object", "array", "string", "integer", "number", "boolean", "null"}
        if isinstance(t, str):
            if t not in valid_types:
                errors.append(f"invalid schema type: {t}")
        elif isinstance(t, list):
            if not t or not all(isinstance(x, str) and x in valid_types for x in t):
                errors.append(f"invalid schema type union: {t}")
        else:
            errors.append("schema type must be string or list")
    if "properties" in schema:
        props = schema["properties"]
        if not isinstance(props, dict):
            errors.append("properties must be an object")
        else:
            for k, sub in props.items():
                ok, sub_errs = is_valid_schema_object(sub)
                if not ok:
                    errors.extend(f"properties.{k}: {e}" for e in sub_errs)
    if "items" in schema and isinstance(schema["items"], dict):
        ok, sub_errs = is_valid_schema_object(schema["items"])
        if not ok:
            errors.extend(f"items: {e}" for e in sub_errs)
    for key in ("oneOf", "anyOf"):
        if key in schema:
            if not isinstance(schema[key], list) or not schema[key]:
                errors.append(f"{key} must be a non-empty array")
            else:
                for idx, sub in enumerate(schema[key]):
                    ok, sub_errs = is_valid_schema_object(sub)
                    if not ok:
                        errors.extend(f"{key}[{idx}]: {e}" for e in sub_errs)
    return len(errors) == 0, errors


def validate_instance(instance: Any, schema: dict[str, Any], path: str = "$") -> list[str]:
    errors: list[str] = []
    if not isinstance(schema, dict):
        return [f"{path}: invalid schema"]

    if "const" in schema and instance != schema["const"]:
        errors.append(f"{path}: expected const {schema['const']!r}, got {instance!r}")
        return errors

    if "enum" in schema and instance not in schema["enum"]:
        errors.append(f"{path}: value {instance!r} not in enum {schema['enum']!r}")
        return errors

    if "oneOf" in schema:
        matches = sum(1 for sub in schema["oneOf"] if not validate_instance(instance, sub, path))
        if matches != 1:
            errors.append(f"{path}: expected exactly 1 oneOf branch to match, got {matches}")
            return errors

    if "anyOf" in schema:
        if not any(not validate_instance(instance, sub, path) for sub in schema["anyOf"]):
            errors.append(f"{path}: matched none of anyOf branches")
            return errors

    if "type" in schema:
        expected = schema["type"]
        types = [expected] if isinstance(expected, str) else expected
        if not any(_type_matches(instance, t) for t in types):
            errors.append(f"{path}: expected type {expected}, got {type(instance).__name__}")
            return errors

    if isinstance(instance, str):
        if "minLength" in schema and len(instance) < schema["minLength"]:
            errors.append(f"{path}: length {len(instance)} < minLength {schema['minLength']}")
        if "maxLength" in schema and len(instance) > schema["maxLength"]:
            errors.append(f"{path}: length {len(instance)} > maxLength {schema['maxLength']}")
        if "pattern" in schema:
            if re.search(schema["pattern"], instance) is None:
                errors.append(f"{path}: {instance!r} does not match pattern {schema['pattern']!r}")

    if isinstance(instance, (int, float)) and not isinstance(instance, bool):
        if "minimum" in schema and instance < schema["minimum"]:
            errors.append(f"{path}: {instance} < minimum {schema['minimum']}")
        if "maximum" in schema and instance > schema["maximum"]:
            errors.append(f"{path}: {instance} > maximum {schema['maximum']}")

    if isinstance(instance, list):
        if "minItems" in schema and len(instance) < schema["minItems"]:
            errors.append(f"{path}: item count {len(instance)} < minItems {schema['minItems']}")
        if "maxItems" in schema and len(instance) > schema["maxItems"]:
            errors.append(f"{path}: item count {len(instance)} > maxItems {schema['maxItems']}")
        if "items" in schema and isinstance(schema["items"], dict):
            for idx, item in enumerate(instance):
                errors.extend(validate_instance(item, schema["items"], f"{path}[{idx}]"))

    if isinstance(instance, dict):
        required = schema.get("required", [])
        for req in required:
            if req not in instance:
                errors.append(f"{path}: missing required key {req!r}")
        props = schema.get("properties", {})
        addl = schema.get("additionalProperties", True)
        for k, v in instance.items():
            if k in props:
                errors.extend(validate_instance(v, props[k], f"{path}.{k}"))
            elif addl is False:
                errors.append(f"{path}: unexpected additional property {k!r}")
            elif isinstance(addl, dict):
                errors.extend(validate_instance(v, addl, f"{path}.{k}"))

    return errors
