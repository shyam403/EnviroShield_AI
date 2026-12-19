"""FastAPI service for the East Godavari flood-risk platform.

Run from risk-engine/:
  .venv/Scripts/python.exe -m uvicorn risk_engine.api:app --host 127.0.0.1 --port 8010
"""
from __future__ import annotations

from typing import Literal

from fastapi import FastAPI, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, ConfigDict, Field

from . import assistant, service, storage

app = FastAPI(
    title="EnviroShield East Godavari Flood Risk API",
    version="2.0.0",
    description=(
        "Flood-risk prediction, town forecasts, evacuation geodata and a grounded disaster assistant "
        "for the undivided East Godavari study area, Andhra Pradesh. Research model, not an official flood warning."
    ),
)

app.add_middleware(
    CORSMiddleware,
    allow_origin_regex=r"^https?://(localhost|127\.0\.0\.1)(:\d+)?$",
    allow_credentials=False,
    allow_methods=["GET", "POST", "OPTIONS"],
    allow_headers=["*"],
)


class RiskInputs(BaseModel):
    model_config = ConfigDict(extra="forbid")

    precipitation_mm: float = Field(..., ge=0.0, le=600.0, description="Rainfall today (mm)")
    rain_3d_mm: float = Field(..., ge=0.0, le=1200.0, description="Rainfall total, last 3 days (mm)")
    rain_7d_mm: float = Field(..., ge=0.0, le=2000.0, description="Rainfall total, last 7 days (mm)")
    temperature_mean_c: float = Field(..., ge=5.0, le=50.0, description="Mean temperature (C)")
    relative_humidity_mean_pct: float = Field(..., ge=0.0, le=100.0, description="Mean relative humidity (%)")
    soil_moisture_0_7: float = Field(..., ge=0.0, le=1.0, description="Soil moisture, 0-7 cm (m3/m3)")
    soil_moisture_7_28: float = Field(..., ge=0.0, le=1.0, description="Soil moisture, 7-28 cm (m3/m3)")
    river_discharge_m3s: float = Field(..., ge=0.0, le=200000.0, description="Daily river discharge (m3/s)")
    river_discharge_change_3d_m3s: float = Field(
        ..., ge=-100000.0, le=100000.0, description="River discharge change over 3 days (m3/s)"
    )


class PredictRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    features: RiskInputs
    context: Literal[
        "user_input",
        "historical_example",
        "forecast_input",
        "scenario_baseline",
    ] = "user_input"
    location_id: str | None = Field(default=None, max_length=64)


class ScenarioRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    features: RiskInputs


class AssistantRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    message: str = Field(..., min_length=1, max_length=1000)
    location_id: str | None = Field(default=None, max_length=64)


@app.get("/api/health")
def health() -> dict:
    return {
        "status": "ok",
        "service": "east-godavari-flood-risk",
        "version": "2.0.0",
        "model_loaded": service.MODEL_PATH.exists(),
        "live_forecast_configured": True,
        "evacuation_network_loaded": service.EVACUATION_PATH.exists(),
        "audit_database": "sqlite",
    }


@app.get("/api/risk/metadata")
def metadata() -> dict:
    try:
        return service.metadata_response()
    except FileNotFoundError as exc:
        raise HTTPException(status_code=503, detail=f"Model artifact is missing: {exc}") from exc


@app.get("/api/risk/inputs")
def inputs() -> dict:
    try:
        return service.inputs_response()
    except FileNotFoundError as exc:
        raise HTTPException(status_code=503, detail=f"Input snapshot is missing: {exc}") from exc


@app.post("/api/risk/predict")
def predict(request: PredictRequest) -> dict:
    try:
        result = service.predict(
            request.features.model_dump(),
            context=request.context,
            location_id=request.location_id,
        )
        storage.record_prediction(f"api:{request.context}", request.location_id, result)
        return result
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except FileNotFoundError as exc:
        raise HTTPException(status_code=503, detail=f"Model artifact is missing: {exc}") from exc


@app.get("/api/risk/validation")
def validation() -> dict:
    try:
        return service.validation_response()
    except FileNotFoundError as exc:
        raise HTTPException(status_code=503, detail=f"Validation report is missing: {exc}") from exc


@app.post("/api/risk/scenarios")
def scenarios(request: ScenarioRequest) -> dict:
    try:
        return service.scenarios_response(request.features.model_dump())
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except FileNotFoundError as exc:
        raise HTTPException(status_code=503, detail=f"Model artifact is missing: {exc}") from exc


@app.get("/api/risk/locations")
def locations(refresh: bool = Query(default=False, description="Fetch a fresh forecast instead of using the 15-minute cache")) -> dict:
    try:
        return service.locations_response(force_refresh=refresh)
    except FileNotFoundError as exc:
        raise HTTPException(status_code=503, detail=f"Location data is missing: {exc}") from exc


@app.get("/api/risk/evacuation")
def evacuation() -> dict:
    try:
        return service.evacuation_response()
    except FileNotFoundError as exc:
        raise HTTPException(
            status_code=503,
            detail=f"Evacuation network is missing. Run scripts/build_evacuation_network.py: {exc}",
        ) from exc


@app.get("/api/risk/history")
def history(limit: int = Query(default=10, ge=1, le=50)) -> dict:
    return {
        "data_kind": "prediction_audit_log",
        **storage.history_response(limit=limit),
    }


@app.post("/api/assistant/chat")
def assistant_chat(request: AssistantRequest) -> dict:
    try:
        return assistant.assistant_response(request.message.strip(), location_id=request.location_id)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except FileNotFoundError as exc:
        raise HTTPException(status_code=503, detail=f"Risk data is missing: {exc}") from exc
