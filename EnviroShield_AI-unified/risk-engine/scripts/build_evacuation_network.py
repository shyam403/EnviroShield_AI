"""Build the bundled East Godavari map, facility and evacuation-route network.

Sources:
- OpenStreetMap facility tags through the Overpass API mirror overpass.openstreetmap.fr
  (OpenStreetMap contributors, ODbL 1.0).
- Driving-route geometry and travel time through the public OSRM demo server
  (OpenStreetMap road data, ODbL 1.0).

The public OSM tile server is NOT used here. No shelter availability, capacity or
road-closure status is invented. OSM schools and community centres are labelled as
candidate evacuation sites because OSM does not confirm that they are open shelters.

Run from risk-engine/:
  .venv/Scripts/python.exe scripts/build_evacuation_network.py
"""
from __future__ import annotations

import json
import math
import time
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
LOCATIONS_PATH = ROOT / "risk_engine" / "locations.json"
OUT_DIR = ROOT / "data" / "geodata"
OUT_PATH = OUT_DIR / "east_godavari_evacuation.json"

OVERPASS_URL = "https://overpass.openstreetmap.fr/api/interpreter"
OSRM_URL = "https://router.project-osrm.org/route/v1/driving"
USER_AGENT = "EnviroShieldAI-EastGodavari/2.0 (offline evacuation dataset build)"
RETRIEVED_ON = "2026-12-19"


def haversine_m(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    radius = 6371000.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    d_lat = math.radians(lat2 - lat1)
    d_lng = math.radians(lng2 - lng1)
    a = math.sin(d_lat / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(d_lng / 2) ** 2
    return 2 * radius * math.asin(math.sqrt(a))


def http_json(url: str, params: dict | None = None, *, data: dict | None = None,
              timeout: int = 60, retries: int = 3) -> dict:
    if params:
        url = f"{url}?{urllib.parse.urlencode(params)}"
    body = urllib.parse.urlencode(data).encode("utf-8") if data else None
    last_error: Exception | None = None
    for attempt in range(retries):
        try:
            request = urllib.request.Request(
                url,
                data=body,
                headers={"User-Agent": USER_AGENT, "Accept": "application/json"},
                method="POST" if body else "GET",
            )
            with urllib.request.urlopen(request, timeout=timeout) as response:
                return json.loads(response.read().decode("utf-8"))
        except Exception as exc:  # noqa: BLE001 - retry network failures
            last_error = exc
            time.sleep(1.5 * (attempt + 1))
    raise RuntimeError(f"Request failed after {retries} attempts: {url}: {last_error}")


def overpass_query(location: dict) -> dict:
    lat, lng = location["lat"], location["lng"]
    query = f"""
[out:json][timeout:50];
(
  nwr["amenity"~"^(hospital|clinic|school|community_centre|police|fire_station)$"](around:12000,{lat},{lng});
  nwr["emergency"~"^(assembly_point|shelter)$"](around:12000,{lat},{lng});
  nwr["building"="cyclone_shelter"](around:12000,{lat},{lng});
);
out center tags;
""".strip()
    payload = http_json(OVERPASS_URL, data={"data": query}, timeout=70, retries=2)
    return payload


def element_point(element: dict) -> tuple[float, float] | None:
    if "lat" in element and "lon" in element:
        return float(element["lat"]), float(element["lon"])
    center = element.get("center")
    if center and "lat" in center and "lon" in center:
        return float(center["lat"]), float(center["lon"])
    return None


def facility_kind(tags: dict) -> str | None:
    if tags.get("amenity") == "hospital":
        return "hospital"
    if tags.get("amenity") == "clinic":
        return "clinic"
    if tags.get("amenity") == "school":
        return "school"
    if tags.get("amenity") == "community_centre":
        return "community_centre"
    if tags.get("amenity") == "police":
        return "police"
    if tags.get("amenity") == "fire_station":
        return "fire_station"
    if tags.get("emergency") in ("shelter", "assembly_point"):
        return "shelter"
    if tags.get("building") == "cyclone_shelter":
        return "shelter"
    return None


def select_facilities(location: dict, payload: dict) -> list[dict]:
    """Pick a small, named, nearby set of facilities for each town."""
    buckets: dict[str, list[tuple[float, dict]]] = {
        "hospital": [],
        "clinic": [],
        "school": [],
        "shelter": [],
        "community_centre": [],
        "police": [],
        "fire_station": [],
    }
    for element in payload.get("elements", []):
        tags = element.get("tags") or {}
        name = (tags.get("name") or "").strip()
        point = element_point(element)
        kind = facility_kind(tags)
        if not name or point is None or kind is None:
            continue
        lower = name.lower()
        if any(word in lower for word in ("veterinary", "diagnostic", "pharmacy", "medical store")):
            continue
        distance = haversine_m(location["lat"], location["lng"], point[0], point[1])
        buckets[kind].append((distance, {"element": element, "tags": tags, "name": name, "point": point}))

    for values in buckets.values():
        values.sort(key=lambda item: (item[0], item[1]["name"]))

    chosen: list[dict] = []
    seen: set[tuple[str, int]] = set()

    def take(kind: str, count: int) -> None:
        for distance, item in buckets[kind][:count]:
            element = item["element"]
            key = (element.get("type", ""), int(element.get("id", 0)))
            if key in seen:
                continue
            seen.add(key)
            tags = item["tags"]
            candidate = kind in ("school", "community_centre", "shelter")
            chosen.append(
                {
                    "local_key": f"{kind}-{element.get('type')}-{element.get('id')}",
                    "name": item["name"],
                    "kind": kind,
                    "evacuation_candidate": candidate,
                    "lat": round(item["point"][0], 6),
                    "lng": round(item["point"][1], 6),
                    "distance_from_town_m": round(distance),
                    "town_id": location["id"],
                    "osm_type": element.get("type"),
                    "osm_id": element.get("id"),
                    "source_type": ",".join(
                        f"{key}={tags[key]}"
                        for key in ("amenity", "emergency", "building")
                        if key in tags
                    ),
                    "source_url": f"https://www.openstreetmap.org/{element.get('type')}/{element.get('id')}",
                    "availability": "not verified",
                    "availability_note": (
                        "Candidate evacuation site from OpenStreetMap tags. OSM does not confirm that it is open, staffed or used as a shelter. Confirm with local authorities (1077) before travel."
                        if candidate
                        else "Location from OpenStreetMap. Operational status and access are not verified."
                    ),
                }
            )

    take("hospital", 2)
    if len(chosen) < 2:
        take("clinic", 1)
    take("school", 2)
    take("shelter", 1)
    if not any(item["kind"] == "shelter" for item in chosen):
        take("community_centre", 1)
    take("police", 1)
    take("fire_station", 1)
    return chosen


def simplify(points: list[list[float]], tolerance: float = 0.00018) -> list[list[float]]:
    """Ramer-Douglas-Peucker simplification on [lat, lng] points."""
    if len(points) <= 2:
        return points

    def perpendicular_distance(point: list[float], start: list[float], end: list[float]) -> float:
        if start == end:
            return math.hypot(point[0] - start[0], point[1] - start[1])
        x0, y0 = start
        x1, y1 = end
        x, y = point
        numerator = abs((y1 - y0) * x - (x1 - x0) * y + x1 * y0 - y1 * x0)
        denominator = math.hypot(y1 - y0, x1 - x0)
        return numerator / denominator if denominator else math.hypot(x - x0, y - y0)

    def rdp(seq: list[list[float]]) -> list[list[float]]:
        if len(seq) <= 2:
            return seq
        start, end = seq[0], seq[-1]
        max_distance = -1.0
        index = 0
        for i in range(1, len(seq) - 1):
            distance = perpendicular_distance(seq[i], start, end)
            if distance > max_distance:
                max_distance = distance
                index = i
        if max_distance > tolerance:
            left = rdp(seq[: index + 1])
            right = rdp(seq[index:])
            return left[:-1] + right
        return [start, end]

    return rdp(points)


def osrm_route(a: tuple[float, float], b: tuple[float, float]) -> dict | None:
    """Fetch a driving route between two (lat, lng) points."""
    coords = f"{a[1]},{a[0]};{b[1]},{b[0]}"
    params = {"overview": "full", "geometries": "geojson", "steps": "true"}
    try:
        payload = http_json(f"{OSRM_URL}/{coords}", params=params, timeout=35, retries=3)
    except RuntimeError:
        return None
    if payload.get("code") != "Ok" or not payload.get("routes"):
        return None
    route = payload["routes"][0]
    geometry = [[round(float(lat), 6), round(float(lng), 6)] for lng, lat in route["geometry"]["coordinates"]]
    road_names: list[str] = []
    for leg in route.get("legs", []):
        for step in leg.get("steps", []):
            name = (step.get("name") or "").strip()
            if name and name not in road_names:
                road_names.append(name)
    return {
        "distance_m": round(float(route["distance"])),
        "duration_s": round(float(route["duration"])),
        "geometry": simplify(geometry),
        "road_names": road_names[:10],
        "routing_source": "OSRM demo server (OpenStreetMap road data)",
    }


def fallback_edge_geometry(a: tuple[float, float], b: tuple[float, float]) -> dict:
    distance = haversine_m(a[0], a[1], b[0], b[1])
    return {
        "distance_m": round(distance),
        "duration_s": round(distance / 8.0),
        "geometry": [[round(a[0], 6), round(a[1], 6)], [round(b[0], 6), round(b[1], 6)]],
        "road_names": [],
        "routing_source": "Indicative straight line only (road route unavailable)",
    }


def main() -> None:
    locations = json.loads(LOCATIONS_PATH.read_text(encoding="utf-8"))["locations"]
    generated_at = datetime.now(timezone.utc).isoformat()
    towns = [
        {
            "node_id": f"town:{loc['id']}",
            "location_id": loc["id"],
            "name": loc["name"],
            "lat": loc["lat"],
            "lng": loc["lng"],
            "current_district": loc["current_district"],
        }
        for loc in locations
    ]

    facilities: list[dict] = []
    overpass_jobs = 0
    overpass_timestamps: list[str] = []
    for loc in locations:
        try:
            payload = overpass_query(loc)
        except RuntimeError as exc:
            print(f"WARN: Overpass failed for {loc['id']}: {exc}")
            continue
        overpass_jobs += 1
        stamp = (payload.get("osm3s") or {}).get("timestamp_osm_base")
        if stamp:
            overpass_timestamps.append(stamp)
        selected = select_facilities(loc, payload)
        for item in selected:
            item["id"] = f"fac:{loc['id']}:{item.pop('local_key')}"
        facilities.extend(selected)
        print(f"facilities {loc['id']}: {len(selected)} selected from {len(payload.get('elements', []))} OSM elements")
        time.sleep(0.8)

    town_nodes: list[dict] = [
        {
            "id": town["node_id"],
            "kind": "town",
            "name": town["name"],
            "town_id": town["location_id"],
            "lat": town["lat"],
            "lng": town["lng"],
        }
        for town in towns
    ]
    nodes: list[dict] = list(town_nodes)
    for item in facilities:
        nodes.append(
            {
                "id": item["id"],
                "kind": "facility",
                "facility_kind": item["kind"],
                "name": item["name"],
                "town_id": item["town_id"],
                "lat": item["lat"],
                "lng": item["lng"],
                "evacuation_candidate": item["evacuation_candidate"],
            }
        )

    edges: list[dict] = []
    skipped_routes: list[dict] = []
    osrm_calls = 0

    def add_edge(a: dict, b: dict, label: str) -> None:
        nonlocal osrm_calls
        route = osrm_route((a["lat"], a["lng"]), (b["lat"], b["lng"]))
        osrm_calls += 1
        used_fallback = route is None
        if route is None:
            skipped_routes.append({"a": a["id"], "b": b["id"], "note": "OSRM route failed; straight-line fallback used."})
            route = fallback_edge_geometry((a["lat"], a["lng"]), (b["lat"], b["lng"]))
        edges.append(
            {
                "id": f"edge:{len(edges) + 1:03d}",
                "a": a["id"],
                "b": b["id"],
                "kind": label,
                "distance_m": route["distance_m"],
                "duration_s": route["duration_s"],
                "road_names": route["road_names"],
                "geometry": route["geometry"],
                "routing_source": route["routing_source"],
                "indicative_only": used_fallback,
            }
        )
        time.sleep(0.35)

    town_pairs = []
    for i, a in enumerate(towns):
        for b in towns[i + 1 :]:
            distance = haversine_m(a["lat"], a["lng"], b["lat"], b["lng"])
            town_pairs.append((distance, a, b))
    town_pairs.sort(key=lambda item: item[0])

    # Start with nearby links under 38 km. The road route may be longer than the
    # straight-line distance, so keep the link threshold generous.
    linked_pairs: list[tuple[dict, dict]] = []
    for distance, a, b in town_pairs:
        if distance <= 38000:
            linked_pairs.append((a, b))
    # Make sure the 10-town graph is connected even if a pair is further away.
    parent = {town["location_id"]: town["location_id"] for town in towns}

    def find(x: str) -> str:
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    for a, b in linked_pairs:
        parent[find(a["location_id"])] = find(b["location_id"])
    for distance, a, b in town_pairs:
        if find(a["location_id"]) != find(b["location_id"]):
            linked_pairs.append((a, b))
            parent[find(a["location_id"])] = find(b["location_id"])

    town_node_by_location = {town["location_id"]: node for town, node in zip(towns, town_nodes)}
    for a, b in linked_pairs:
        add_edge(town_node_by_location[a["location_id"]], town_node_by_location[b["location_id"]], "town_link")

    facility_node_by_id = {node["id"]: node for node in nodes if node["kind"] == "facility"}
    for item in facilities:
        town_node = town_node_by_location[item["town_id"]]
        add_edge(town_node, facility_node_by_id[item["id"]], "facility_access")

    latitudes = [node["lat"] for node in nodes]
    longitudes = [node["lng"] for node in nodes]
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    output = {
        "schema_version": 2,
        "district": "Undivided East Godavari study area, Andhra Pradesh, India",
        "generated_at_utc": generated_at,
        "retrieved_on": RETRIEVED_ON,
        "attribution": {
            "facilities": "OpenStreetMap contributors, ODbL 1.0, retrieved through the Overpass API mirror overpass.openstreetmap.fr",
            "routing": "OSRM demo server on OpenStreetMap road data, ODbL 1.0; OSM tiles are not downloaded",
            "coordinates": "OpenStreetMap Nominatim, ODbL 1.0",
            "overpass_base_timestamps": sorted(set(overpass_timestamps)),
        },
        "bounds": {
            "min_lat": round(min(latitudes) - 0.06, 4),
            "max_lat": round(max(latitudes) + 0.06, 4),
            "min_lng": round(min(longitudes) - 0.06, 4),
            "max_lng": round(max(longitudes) + 0.06, 4),
        },
        "network_notes": [
            "This is a town-linked evacuation graph, not the full East Godavari road network. Facility access edges connect each facility to its nearest town centre through an OSRM driving route.",
            "Route geometry and travel time come from the public OSRM demo server. If that call fails, the edge is marked indicative_only and uses a straight line.",
            "No verified live road-closure or shelter-availability feed is connected. Routes avoid nodes with higher predicted flood risk, but they do not avoid confirmed flooded roads.",
            "OSM schools, community centres, shelters and assembly points are candidate evacuation sites. Their open status, capacity and official shelter designation are not verified.",
        ],
        "road_status": {
            "status": "unavailable",
            "message": "No verified live East Godavari road-closure or road-condition feed is connected. Treat routes as risk-weighted guidance, not confirmed safe roads. Check district advisories before travel.",
            "verified_closures": [],
        },
        "towns": towns,
        "facilities": facilities,
        "nodes": nodes,
        "edges": edges,
        "build": {
            "overpass_queries_ok": overpass_jobs,
            "osrm_route_calls": osrm_calls,
            "facility_count": len(facilities),
            "edge_count": len(edges),
            "fallback_edges": len(skipped_routes),
            "skipped_routes": skipped_routes,
        },
    }
    OUT_PATH.write_text(json.dumps(output, indent=2) + "\n", encoding="utf-8")
    print(
        f"Wrote {OUT_PATH.relative_to(ROOT)}: {len(facilities)} facilities, "
        f"{len(towns)} towns, {len(edges)} edges, {len(skipped_routes)} fallback edges"
    )


if __name__ == "__main__":
    main()
