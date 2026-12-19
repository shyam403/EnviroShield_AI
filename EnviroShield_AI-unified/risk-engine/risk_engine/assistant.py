"""Grounded disaster assistant for East Godavari flood risk.

The assistant is deterministic and retrieval-based. It reads the same model
predictions, live forecast status, verified official facts and OpenStreetMap
facility records as the dashboard. It does not generate free-form weather facts
or flood warnings.
"""
from __future__ import annotations

import math
from datetime import datetime, timezone
from typing import Any

from . import service


def _haversine_m(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    radius = 6371000.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    d_lat = math.radians(lat2 - lat1)
    d_lng = math.radians(lng2 - lng1)
    a = math.sin(d_lat / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(d_lng / 2) ** 2
    return 2 * radius * math.asin(math.sqrt(a))


def _format_km(meters: float) -> str:
    return f"{meters / 1000:.1f} km" if meters >= 1000 else f"{round(meters)} m"


def _find_location(message: str, requested_id: str | None, locations: list[dict[str, Any]]) -> dict[str, Any] | None:
    lower = message.lower()
    # Match full names first, then a short alias.
    aliases = {
        "rajahmundry": "rajamahendravaram",
        "rajamahendravaram": "rajamahendravaram",
        "samalkot": "samarlakota",
        "samarlakota": "samarlakota",
        "anaparthi": "anaparti",
        "anaparti": "anaparti",
    }
    for token, location_id in aliases.items():
        if token in lower:
            match = next((item for item in locations if item["id"] == location_id), None)
            if match:
                return match
    for item in locations:
        if item["name"].lower() in lower or item["id"] in lower:
            return item
    if requested_id:
        return next((item for item in locations if item["id"] == requested_id), None)
    return None


def _suggestions(has_location: bool) -> list[str]:
    base = [
        "Which areas have higher flood risk today?",
        "What precautions should residents take?",
    ]
    if has_location:
        return [
            "What is the flood risk in my location?",
            "Why is this location at this risk level?",
            "Which parameters influence the prediction?",
            "Where are the nearest candidate shelters?",
            *base,
        ]
    return ["What is the flood risk in Kakinada?", *base, "Where are the nearest candidate shelters in Rajamahendravaram?"]


def _base_response(
    answer: str,
    *,
    data_basis: list[str],
    sources: list[str],
    location: dict[str, Any] | None = None,
    location_item: dict[str, Any] | None = None,
) -> dict[str, Any]:
    today = (location_item or {}).get("today") if location_item else None
    return {
        "assistant_type": "grounded_retrieval_assistant",
        "answer": answer,
        "location_id": location["id"] if location else None,
        "location_name": location["name"] if location else None,
        "data_basis": data_basis,
        "risk_level": today.get("risk_level") if today else None,
        "probability_percent": today.get("probability_percent") if today else None,
        "sources": sorted(set(sources)),
        "limitations": service.LIMITATIONS[:4],
        "suggested_questions": _suggestions(bool(location)),
    }


def _nearest_facilities(location: dict[str, Any], limit: int = 5) -> list[dict[str, Any]]:
    try:
        geodata = service.load_evacuation_geodata()
    except FileNotFoundError:
        return []
    facilities = []
    for item in geodata.get("facilities", []):
        distance = _haversine_m(location["lat"], location["lng"], item["lat"], item["lng"])
        facilities.append({**item, "distance_from_location_m": round(distance)})
    facilities.sort(key=lambda item: (not item.get("evacuation_candidate"), item["distance_from_location_m"]))
    return facilities[:limit]


def _risk_answer(location: dict[str, Any], item: dict[str, Any]) -> dict[str, Any]:
    today = item.get("today")
    if item.get("data_status") != "ok" or not today:
        return _base_response(
            f"Live forecast data is unavailable for {location['name']} right now, so I cannot give a current town estimate. "
            "The app will not substitute old values or invent a forecast. Check the data status again later, or use the Model & validation tab to run a clearly labelled manual estimate from known inputs. "
            "For official warnings, follow APSDMA, CWC and district administration advisories.",
            data_basis=["live forecast status: unavailable for this town"],
            sources=["Open-Meteo forecast API status", "GloFAS forecast status"],
            location=location,
            location_item=item,
        )

    factors = today.get("top_factors") or []
    factor_text = "; ".join(
        f"{factor['label']} ({factor['value']} {factor['unit']}, {'raises' if factor['contribution'] >= 0 else 'lowers'} risk by {abs(factor['contribution']) * 100:.1f} points)"
        for factor in factors[:3]
    )
    periods = item.get("risk_periods") or []
    period_text = ", ".join(
        f"{period['date']}: {period['risk_level']} ({period['probability_percent']:.1f}%)" for period in periods
    )
    answer = (
        f"{location['name']} ({location['current_district']}): {today['risk_level']} risk for {today.get('forecast_date', 'the first forecast day')}, "
        f"with a model flood probability of {today['probability_percent']:.1f}% and class confidence of {today['confidence_percent']:.1f}%.\n\n"
        f"Forecast periods: {period_text}.\n"
        f"Main factors: {factor_text}.\n\n"
        f"Basis: town-specific weather and soil forecast applied to the district-trained model, with shared GloFAS river discharge near Dowlaiswaram. {item.get('scope_note', '')}\n"
        "This is a research estimate, not an official flood warning or an exact date/location forecast."
    )
    return _base_response(
        answer,
        data_basis=[
            f"Open-Meteo forecast for {location['name']} (grid {item.get('forecast_grid', {}).get('latitude')}, {item.get('forecast_grid', {}).get('longitude')})",
            "GloFAS forecast river discharge at Dowlaiswaram grid point",
            f"{today.get('model_name', 'District flood model')} output and occlusion factors",
        ],
        sources=["Open-Meteo Forecast API", "Open-Meteo Flood API (GloFAS)", "East Godavari 2019-2024 verified event labels"],
        location=location,
        location_item=item,
    )


def answer(message: str, location_id: str | None = None) -> dict[str, Any]:
    cleaned = " ".join(message.strip().split())
    if not cleaned:
        raise ValueError("Please enter a question.")
    lower = cleaned.lower()
    locations_payload = service.locations_response()
    locations = locations_payload["locations"]
    selected = _find_location(cleaned, location_id, locations)
    selected_item = selected

    # 1. Greeting / capability question.
    if any(word in lower for word in ("hello", "hi ", "hey", "help", "what can you do")):
        status_note = {
            "live": "Town forecasts are available now.",
            "partial": "Some town forecasts are available now; others show data unavailable.",
            "unavailable": "Live town forecasts are currently unavailable. I will say so instead of guessing.",
        }[locations_payload["data_status"]]
        return _base_response(
            f"Hello. I am the EnviroShield flood assistant. {status_note} I can explain the model risk for an East Godavari town, list the main factors, rank towns with higher estimated risk, give precautions, and find nearest OpenStreetMap candidate shelters or hospitals. "
            "I use live model outputs and verified records only.",
            data_basis=["live forecast status", "district flood model", "OpenStreetMap facility records"],
            sources=["East Godavari flood-risk model", "Open-Meteo", "OpenStreetMap"],
            location=selected,
            location_item=selected_item,
        )

    # 2. Nearest shelters / hospitals / evacuation places.
    if any(word in lower for word in ("shelter", "hospital", "evacuat", "safe place", "relief camp", "nearest")):
        if not selected:
            return _base_response(
                "Tell me which town you are in, for example Kakinada, Rajamahendravaram or Amalapuram. I can then list the nearest OpenStreetMap candidate shelters, schools and hospitals with distances. I do not have a verified live shelter-availability list.",
                data_basis=["OpenStreetMap facility records"],
                sources=["OpenStreetMap contributors (ODbL 1.0)"],
            )
        facilities = _nearest_facilities(selected, limit=5)
        if not facilities:
            return _base_response(
                f"No OpenStreetMap facility records are bundled near {selected['name']}. Call 1077 for the district emergency operations centre or 112 for emergency help.",
                data_basis=["bundled OpenStreetMap facility records: none near this town"],
                sources=["OpenStreetMap contributors (ODbL 1.0)"],
                location=selected,
                location_item=selected_item,
            )
        lines = []
        for item in facilities:
            kind = item["kind"].replace("_", " ")
            candidate = "candidate evacuation site" if item.get("evacuation_candidate") else "emergency service"
            lines.append(
                f"- {item['name']} ({kind}, {candidate}), about {_format_km(item['distance_from_location_m'])} from the town centre"
            )
        answer_text = (
            f"Nearest OpenStreetMap records around {selected['name']}:\n" + "\n".join(lines) + "\n\n"
            "Open status, capacity and official shelter designation are NOT verified. Schools and community centres are candidate sites only. Confirm with the district emergency operations centre (1077) before travel. For an immediate emergency call 112 or 108."
        )
        return _base_response(
            answer_text,
            data_basis=["OpenStreetMap facility tags near the selected town", "straight-line distance from town centre"],
            sources=["OpenStreetMap contributors (ODbL 1.0)", "OSRM demo server"],
            location=selected,
            location_item=selected_item,
        )

    # 3. Rank areas with higher risk.
    if any(word in lower for word in ("which areas", "higher risk", "highest risk", "where is", "compare", "rank")):
        ok = [item for item in locations if item.get("data_status") == "ok" and item.get("today")]
        if not ok:
            return _base_response(
                "Live town forecasts are unavailable right now, so I cannot rank towns. I will not rank them from old data as if it were current. The frozen 2019-2024 dataset can still be used in Model & validation for a clearly labelled historical check.",
                data_basis=["live forecast status: unavailable"],
                sources=["Open-Meteo forecast API status", "GloFAS forecast status"],
            )
        ranked = sorted(ok, key=lambda item: item["today"]["flood_probability"], reverse=True)[:4]
        lines = [
            f"- {item['name']}: {item['today']['risk_level']} ({item['today']['probability_percent']:.1f}% probability)"
            for item in ranked
        ]
        answer_text = (
            "Highest current model estimates among towns with live forecast data:\n"
            + "\n".join(lines)
            + f"\n\n{len(ok)} of {len(locations)} towns have live forecast inputs. These are relative estimates from one district-trained model, not official rankings or town-level accuracy claims."
        )
        top = ranked[0]
        return _base_response(
            answer_text,
            data_basis=["Open-Meteo town forecasts", "GloFAS Dowlaiswaram discharge", "district flood model"],
            sources=["Open-Meteo Forecast API", "Open-Meteo Flood API (GloFAS)"],
            location=selected or next((loc for loc in locations if loc["id"] == top["id"]), None),
            location_item=selected_item,
        )

    # 4. Parameters / why this risk.
    if any(word in lower for word in ("why", "factor", "parameter", "influence", "reason", "explain")):
        if not selected:
            return _base_response(
                "The model uses nine inputs: rainfall today, 3-day and 7-day rainfall, mean temperature, mean humidity, soil moisture at 0-7 cm and 7-28 cm, Godavari river discharge and the 3-day discharge change. "
                "Tell me a town to see which three factors raise or lower its current estimate most.",
                data_basis=["model feature definitions"],
                sources=["East Godavari flood-risk model"],
            )
        if selected_item.get("data_status") != "ok" or not selected_item.get("today"):
            return _base_response(
                f"Live forecast data is unavailable for {selected['name']}, so there are no current factors to explain. I can only list the model inputs without pretending they have current values: rainfall today, 3-day rain, 7-day rain, temperature, humidity, two soil-moisture layers, river discharge and 3-day discharge change.",
                data_basis=["live forecast status: unavailable", "model feature definitions"],
                sources=["Open-Meteo forecast API status"],
                location=selected,
                location_item=selected_item,
            )
        today = selected_item["today"]
        factor_lines = [
            f"- {factor['label']}: {factor['value']} {factor['unit']}; {'raises' if factor['contribution'] >= 0 else 'lowers'} the flood probability by {abs(factor['contribution']) * 100:.1f} percentage points compared with the training median."
            for factor in today["top_factors"]
        ]
        answer_text = (
            f"Current estimate for {selected['name']} is {today['risk_level']} ({today['probability_percent']:.1f}%). The three largest factors are:\n"
            + "\n".join(factor_lines)
            + "\n\nRiver discharge is shared at the Dowlaiswaram GloFAS point, while rainfall, temperature, humidity and soil moisture use the town's forecast grid. The factor scores are occlusion changes, not proof that a factor caused flooding."
        )
        return _base_response(
            answer_text,
            data_basis=["model prediction for the selected town", "occlusion factor contributions against training medians"],
            sources=["Open-Meteo Forecast API", "Open-Meteo Flood API (GloFAS)", "East Godavari flood-risk model"],
            location=selected,
            location_item=selected_item,
        )

    # 5. Precautions.
    if any(word in lower for word in ("precaution", "safety", "what should", "advice", "prepare", "do if", "evacuation plan")):
        level = (selected_item.get("today") or {}).get("risk_level") if selected_item else None
        intro = (
            f"Current model estimate for {selected['name']} is {level} ({(selected_item.get('today') or {}).get('probability_percent', 0):.1f}%)."
            if selected and level
            else "I do not have a current town estimate for safety advice right now."
        )
        level_advice = {
            "Critical": "Treat this as a high-priority preparedness signal: keep documents and medicines ready, identify a safe route and a candidate shelter, and follow any evacuation order immediately.",
            "High": "Prepare to move if authorities issue an order. Charge phones and power banks, keep drinking water and medicines ready, and agree a meeting point with family.",
            "Moderate": "Stay alert, check official advisories, keep phones charged and avoid low-lying riverbanks, canals and underpasses during heavy rain.",
            "Low": "Keep normal monsoon precautions: follow official advisories and do not enter flooded roads or streams.",
        }.get(level, "Check official advisories and know your nearest higher ground.")
        answer_text = (
            f"{intro}\n{level_advice}\n\n"
            "General flood precautions:\n"
            "- Move to higher ground early if water rises or officials advise evacuation.\n"
            "- Never walk or drive through flood water; it can hide open drains, currents and damaged roads.\n"
            "- Keep drinking water, medicines, dry food, a torch and charged phones ready.\n"
            "- Follow APSDMA, CWC and district administration instructions. Call 112 for emergency help, 1077 for the district emergency operations centre and 108 for an ambulance.\n\n"
            "This is general preparedness guidance, not an official evacuation order."
        )
        return _base_response(
            answer_text,
            data_basis=["general flood preparedness guidance", "current model risk where available"],
            sources=["Model prediction", "National and state emergency helplines"],
            location=selected,
            location_item=selected_item,
        )

    # 6. Town risk / default intent.
    if selected:
        if not any(word in lower for word in ("risk", "flood", "safe", "today", "forecast", "my location", "weather")):
            # Unknown message that mentions a town: still give a concise grounded status.
            pass
        return _risk_answer(selected, selected_item)

    return _base_response(
        "I can answer questions about flood risk for these East Godavari study-area towns: "
        + ", ".join(loc["name"] for loc in locations)
        + ". Tell me your town, or ask which areas have higher risk, what precautions to take, or where the nearest candidate shelters are. I only use the prediction engine, live forecast status and verified bundled records.",
        data_basis=["supported town list and flood-risk knowledge base"],
        sources=["East Godavari flood-risk model", "Open-Meteo", "OpenStreetMap"],
    )


def assistant_response(message: str, location_id: str | None = None) -> dict[str, Any]:
    result = answer(message, location_id=location_id)
    return {
        "generated_at_utc": datetime.now(timezone.utc).isoformat(),
        "assistant_note": "Grounded assistant. Answers use the flood-risk model, live forecast status, verified official facts and OpenStreetMap records. It does not generate free-form forecasts.",
        **result,
    }
