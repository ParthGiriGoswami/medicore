#!/usr/bin/env python3
"""
MediCore Clinical Data Processing & Operational Analytics Engine (Synthetic Data Only).
Provides deterministic validation of synthetic lab/appointment datasets and operational
metrics (utilization, wait time, lab turnaround, population demographics) without
generating medical diagnoses or treatment recommendations.
"""

from __future__ import annotations

import json
import sys
import time
from datetime import datetime
from statistics import mean
from typing import Any

LAB_REFERENCE_CATALOG: dict[str, dict[str, Any]] = {
    "HGB": {"unit": "g/dL", "min": 12.0, "max": 17.5},
    "GLU": {"unit": "mg/dL", "min": 70.0, "max": 99.0},
    "K": {"unit": "mmol/L", "min": 3.5, "max": 5.1},
    "WBC": {"unit": "10^9/L", "min": 4.5, "max": 11.0},
    "CREAT": {"unit": "mg/dL", "min": 0.6, "max": 1.3},
    "CRP": {"unit": "mg/L", "min": 0.0, "max": 5.0},
}


def _parse_iso(ts: str | None) -> datetime | None:
    if not ts or not isinstance(ts, str):
        return None
    try:
        cleaned = ts.strip().replace("Z", "+00:00")
        return datetime.fromisoformat(cleaned)
    except ValueError:
        return None


def validate_synthetic_lab_dataset(records: list[dict[str, Any]]) -> dict[str, Any]:
    started = time.perf_counter()
    valid_records: list[dict[str, Any]] = []
    quarantined: list[dict[str, Any]] = []

    for idx, row in enumerate(records):
        if not isinstance(row, dict):
            quarantined.append({"index": idx, "reason": "Record must be a JSON object"})
            continue

        record_id = row.get("record_id") or row.get("id") or f"row-{idx + 1}"
        test_code = str(row.get("test_code", "")).strip().upper()
        unit = str(row.get("unit", "")).strip()
        raw_val = row.get("result_value")

        errors: list[str] = []
        if test_code not in LAB_REFERENCE_CATALOG:
            errors.append(f"Unsupported or missing test_code '{test_code}'")
        else:
            expected_unit = LAB_REFERENCE_CATALOG[test_code]["unit"]
            if unit != expected_unit:
                errors.append(f"Unit mismatch for {test_code}: got '{unit}', expected '{expected_unit}'")

        numeric_val: float | None = None
        if raw_val is None or raw_val == "":
            errors.append("Missing result_value")
        else:
            try:
                numeric_val = float(raw_val)
                if numeric_val < 0 or numeric_val > 100000:
                    errors.append(f"Out-of-bounds numeric value {numeric_val}")
            except (TypeError, ValueError):
                errors.append(f"Non-numeric result_value '{raw_val}'")

        if errors:
            quarantined.append({
                "index": idx,
                "record_id": str(record_id),
                "test_code": test_code or None,
                "errors": errors,
            })
            continue

        assert numeric_val is not None
        meta = LAB_REFERENCE_CATALOG[test_code]
        range_status = "within_reference"
        if numeric_val < meta["min"] or numeric_val > meta["max"]:
            range_status = "outside_reference"

        valid_records.append({
            "record_id": str(record_id),
            "test_code": test_code,
            "result_value": round(numeric_val, 3),
            "unit": unit,
            "reference_min": meta["min"],
            "reference_max": meta["max"],
            "range_status": range_status,
        })

    elapsed_ms = round((time.perf_counter() - started) * 1000, 3)
    return {
        "total_processed": len(records),
        "valid_count": len(valid_records),
        "quarantined_count": len(quarantined),
        "valid_records": valid_records,
        "quarantined_records": quarantined,
        "benchmark_ms": elapsed_ms,
        "notice": "Operational unit and reference-range validation only; no medical diagnoses generated.",
    }


def compute_operational_analytics(payload: dict[str, Any]) -> dict[str, Any]:
    started = time.perf_counter()
    appointments: list[dict[str, Any]] = payload.get("appointments", [])
    lab_orders: list[dict[str, Any]] = payload.get("lab_orders", [])
    patients: list[dict[str, Any]] = payload.get("patients", [])

    # 1. Appointment Utilization by Department & Status
    by_status: dict[str, int] = {}
    by_department: dict[str, dict[str, int]] = {}
    wait_minutes: list[float] = []

    for appt in appointments:
        status = str(appt.get("status", "unknown"))
        dept = str(appt.get("department_name", "Unassigned"))
        by_status[status] = by_status.get(status, 0) + 1

        dept_bucket = by_department.setdefault(dept, {"total": 0, "completed": 0, "cancelled_or_no_show": 0})
        dept_bucket["total"] += 1
        if status == "completed":
            dept_bucket["completed"] += 1
        elif status in ("cancelled", "no_show"):
            dept_bucket["cancelled_or_no_show"] += 1

        checked_in = _parse_iso(appt.get("checked_in_at"))
        encounter_start = _parse_iso(appt.get("encounter_started_at")) or _parse_iso(appt.get("start_utc"))
        if checked_in and encounter_start:
            delta_min = (encounter_start - checked_in).total_seconds() / 60.0
            if 0 <= delta_min <= 480:
                wait_minutes.append(delta_min)

    total_appts = len(appointments)
    active_or_done = sum(v for k, v in by_status.items() if k not in ("cancelled", "no_show"))
    utilization_pct = round((active_or_done / total_appts) * 100, 1) if total_appts > 0 else 0.0

    # 2. Lab Turnaround Times
    turnaround_minutes: list[float] = []
    lab_status_counts: dict[str, int] = {}
    for order in lab_orders:
        l_status = str(order.get("status", "unknown"))
        lab_status_counts[l_status] = lab_status_counts.get(l_status, 0) + 1
        ordered_at = _parse_iso(order.get("ordered_at"))
        completed_at = _parse_iso(order.get("completed_at"))
        if ordered_at and completed_at:
            diff_min = (completed_at - ordered_at).total_seconds() / 60.0
            if 0 <= diff_min <= 10080:
                turnaround_minutes.append(diff_min)

    # 3. Synthetic Population Operational Breakdown (Age brackets & consent participation)
    age_brackets = {"0-17": 0, "18-39": 0, "40-64": 0, "65+": 0, "unknown": 0}
    ref_year = datetime.utcnow().year
    for pat in patients:
        dob = str(pat.get("dob", ""))
        if len(dob) >= 4 and dob[:4].isdigit():
            age = ref_year - int(dob[:4])
            if age < 18:
                age_brackets["0-17"] += 1
            elif age < 40:
                age_brackets["18-39"] += 1
            elif age < 65:
                age_brackets["40-64"] += 1
            else:
                age_brackets["65+"] += 1
        else:
            age_brackets["unknown"] += 1

    elapsed_ms = round((time.perf_counter() - started) * 1000, 3)

    return {
        "utilization": {
            "total_appointments": total_appts,
            "utilization_rate_pct": utilization_pct,
            "by_status": by_status,
            "by_department": [
                {"department": k, **v} for k, v in sorted(by_department.items())
            ],
        },
        "wait_time": {
            "sample_size": len(wait_minutes),
            "avg_wait_minutes": round(mean(wait_minutes), 1) if wait_minutes else 0.0,
            "max_wait_minutes": round(max(wait_minutes), 1) if wait_minutes else 0.0,
        },
        "lab_turnaround": {
            "total_orders": len(lab_orders),
            "completed_samples": len(turnaround_minutes),
            "avg_turnaround_minutes": round(mean(turnaround_minutes), 1) if turnaround_minutes else 0.0,
            "by_status": lab_status_counts,
        },
        "synthetic_population": {
            "consented_patient_count": len(patients),
            "age_brackets": age_brackets,
        },
        "benchmark_ms": elapsed_ms,
        "disclaimer": "Synthetic operational analytics only. Does not generate diagnoses or treatment recommendations.",
    }


def main() -> int:
    raw = sys.stdin.read()
    try:
        req = json.loads(raw) if raw.strip() else {}
    except json.JSONDecodeError as exc:
        sys.stdout.write(json.dumps({"error": f"Invalid JSON input: {exc}"}))
        return 1

    mode = req.get("mode", "analytics")
    if mode == "validate_labs":
        records = req.get("records", [])
        if not isinstance(records, list):
            sys.stdout.write(json.dumps({"error": "records must be a JSON array"}))
            return 1
        result = validate_synthetic_lab_dataset(records)
    else:
        result = compute_operational_analytics(req.get("payload", {}))

    sys.stdout.write(json.dumps(result))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
