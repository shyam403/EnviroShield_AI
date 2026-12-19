export type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[];

export type Database = {
  __InternalSupabase: {
    PostgrestVersion: "14.5";
  };
  public: {
    Tables: {
      flood_telemetry: {
        Row: {
          id: string;
          station_id: string;
          station_name: string | null;
          mode: string;
          rainfall_intensity_mm_h: number;
          rainfall_24h_mm: number | null;
          rainfall_72h_mm: number | null;
          river_water_level_m: number;
          water_level_rise_rate_m_h: number | null;
          river_discharge_m3_s: number | null;
          soil_moisture_pct: number;
          reservoir_level_m: number;
          reservoir_inflow_m3_s: number | null;
          reservoir_outflow_m3_s: number | null;
          latitude: number | null;
          longitude: number | null;
          sensor_timestamp: string;
          received_at: string;
          created_at: string;
          risk_level: string;
          provenance: Json;
          ingest_key: string | null;
          source: string;
          simulation: boolean;
        };
        Insert: Record<string, unknown>;
        Update: Record<string, unknown>;
        Relationships: [];
      };
      flood_predictions: {
        Row: {
          id: string;
          station_id: string;
          horizon_hours: number;
          flood_probability_pct: number | null;
          risk_category: string | null;
          warning_status: string;
          model_name: string;
          model_version: string | null;
          model_status: string;
          calibrated: boolean;
          model_confidence: number | null;
          contributing_parameters: Json;
          input_snapshot: Json;
          trigger_telemetry_id: string | null;
          predicted_for: string | null;
          created_at: string;
        };
        Insert: Record<string, unknown>;
        Update: Record<string, unknown>;
        Relationships: [];
      };
      flood_alerts: {
        Row: {
          area: string | null;
          id: string;
          issued_at: string;
          message: string;
          severity: string;
          source: string;
          title: string;
          updated_at: string;
          water_level_m: number | null;
          station_id: string | null;
          risk_level: string | null;
          trigger_type: string | null;
          trigger_telemetry_id: string | null;
          trigger_prediction_id: string | null;
          contributing_parameters: Json;
          dedup_key: string | null;
          active: boolean;
        };
        Insert: Record<string, unknown>;
        Update: Record<string, unknown>;
        Relationships: [];
      };
      hazard_zones: {
        Row: {
          id: string;
          name: string;
          polygon: Json;
          reason: string | null;
          reported_at: string;
          risk: string;
          source: string;
          updated_at: string;
        };
        Insert: Record<string, unknown>;
        Update: Record<string, unknown>;
        Relationships: [];
      };
      road_closures: {
        Row: {
          id: string;
          lat: number;
          lng: number;
          passable: boolean;
          reason: string | null;
          reported_at: string;
          road_name: string;
          source: string;
          updated_at: string;
        };
        Insert: Record<string, unknown>;
        Update: Record<string, unknown>;
        Relationships: [];
      };
      shelters: {
        Row: {
          capacity: number | null;
          contact: string | null;
          id: string;
          is_open: boolean;
          kind: string;
          lat: number;
          lng: number;
          name: string;
          occupancy: number | null;
          source: string;
          updated_at: string;
        };
        Insert: Record<string, unknown>;
        Update: Record<string, unknown>;
        Relationships: [];
      };
      sensor_devices: {
        Row: {
          device_id: string;
          display_name: string;
          device_type: string;
          is_demo_location: boolean;
          latitude: number | null;
          longitude: number | null;
          location_description: string | null;
          region: string;
          is_active: boolean;
          last_location_at: string | null;
          created_at: string;
          updated_at: string;
          updated_by: string | null;
        };
        Insert: Record<string, unknown>;
        Update: Record<string, unknown>;
        Relationships: [];
      };
      profiles: {
        Row: { id: string; email: string | null; role: string; created_at: string };
        Insert: Record<string, unknown>;
        Update: Record<string, unknown>;
        Relationships: [];
      };
      simulation_commands: {
        Row: {
          id: string;
          action: string;
          payload: Json;
          status: string;
          requested_by: string | null;
          created_at: string;
          processed_at: string | null;
          result: string | null;
        };
        Insert: Record<string, unknown>;
        Update: Record<string, unknown>;
        Relationships: [];
      };
    };
    Views: { [_ in never]: never };
    Functions: {
      owner_set_flood_telemetry: {
        Args: {
          p_rainfall_intensity_mm_h: number;
          p_river_water_level_m: number;
          p_water_level_rise_rate_m_h?: number | null;
          p_soil_moisture_pct?: number | null;
          p_reservoir_level_m?: number | null;
          p_station_id?: string;
        };
        Returns: Database["public"]["Tables"]["flood_telemetry"]["Row"];
      };
    };
    Enums: { [_ in never]: never };
    CompositeTypes: { [_ in never]: never };
  };
};

export const Constants = { public: { Enums: {} } } as const;
