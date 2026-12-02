"""
Standalone FastAPI service wrapper for MediCore Clinical Analytics (Assessment 06).
Exposes typed Pydantic endpoints for appointment utilization, wait-time, lab turnaround,
synthetic population operational reports, and dataset validation.
"""

from typing import Any
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, Field

from clinical_analytics import compute_operational_analytics, validate_synthetic_lab_dataset

app = FastAPI(
    title="MediCore Clinical Analytics Service",
    version="1.0.0",
    description="Operational hospital analytics & synthetic dataset validation (no medical diagnosis generation).",
)


class LabValidationRequest(BaseModel):
    records: list[dict[str, Any]] = Field(..., min_length=1, max_length=5000)


class OperationalAnalyticsRequest(BaseModel):
    appointments: list[dict[str, Any]] = Field(default_factory=list)
    lab_orders: list[dict[str, Any]] = Field(default_factory=list)
    patients: list[dict[str, Any]] = Field(default_factory=list)


@app.get("/health")
def health() -> dict[str, str]:
    return {"status": "ok", "service": "medicore-python-analytics"}


@app.post("/analytics/validate-labs")
def validate_labs(req: LabValidationRequest) -> dict[str, Any]:
    try:
        return validate_synthetic_lab_dataset(req.records)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/analytics/operational-report")
def operational_report(req: OperationalAnalyticsRequest) -> dict[str, Any]:
    return compute_operational_analytics(req.model_dump())
