#include <zephyr/kernel.h>
#include <zephyr/sys/printk.h>
#include <zephyr/sys/sys_io.h>
#include <zephyr/drivers/uart.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>

#include "risk_thresholds.h"

/*
 * EnviroShield AI flood-only virtual station (STM32H753 + Zephyr + Renode).
 *
 * All values are SIMULATED or DERIVED. No physical sensor is present and the
 * firmware never claims a physical measurement. The UART output is one JSON
 * object per line using shared/flood_telemetry_contract.json.
 */

/* STM32H753 GPIOG base */
#ifndef GPIOG_BASE
#define GPIOG_BASE  0x58021800
#endif
#define GPIOG_MODER_REG (GPIOG_BASE + 0x00)
#define GPIOG_IDR_REG   (GPIOG_BASE + 0x10)

/* Renode buttons: PG7, PG8, PG9, PG10 */
#define SW1_MASK (1U << 7)
#define SW2_MASK (1U << 8)
#define SW3_MASK (1U << 9)
#define SW4_MASK (1U << 10)

/* Direct simulated readings (fixed-point units in the variable comment). */
static int rainfall_intensity_x10 = 85;   /* 0.1 mm/h  -> 8.5 mm/h */
static int river_level_cm = 265;          /* cm        -> 2.65 m */
static int soil_moisture_pct = 62;        /* % */
static int reservoir_level_cm = 1120;     /* cm        -> 11.20 m */
static int rise_rate_cm_h = 4;            /* cm/h      -> 0.04 m/h */

/* Derived values (clearly derived from the simulated readings above). */
static int rain24_acc_x10 = 0;
static int rain72_acc_x10 = 0;
static int rainfall_24h_tenths_mm = 0;
static int rainfall_72h_tenths_mm = 0;
static int river_discharge_m3_s = 0;
static int reservoir_inflow_m3_s = 0;
static int reservoir_outflow_m3_s = 0;

static int cycle = 0;
static bool manual_mode = false;
static int scenario = 0; /* 0=normal, 1=high flood, 2=reservoir surge */

static int r_dir = 1;
static int l_dir = 1;
static int s_dir = 1;
static int res_dir = 1;

static uint32_t button_idle;
static uint32_t button_previous;

static int clamp_int(int value, int min, int max)
{
    if (value < min) return min;
    if (value > max) return max;
    return value;
}

static void derive_values(void)
{
    /* Rainfall accumulation over 24 h from the simulated intensity (2 s tick). */
    rain24_acc_x10 += rainfall_intensity_x10;
    if (rain24_acc_x10 >= 1800) {
        rain24_acc_x10 -= 1800;
        rainfall_24h_tenths_mm += 1;
    }
    /* 72 h accumulation uses a slower 3x window, labelled derived. */
    rain72_acc_x10 += rainfall_intensity_x10;
    if (rain72_acc_x10 >= 600) {
        rain72_acc_x10 -= 600;
        rainfall_72h_tenths_mm += 1;
    }
    if (rainfall_24h_tenths_mm > 19999) rainfall_24h_tenths_mm = 19999;
    if (rainfall_72h_tenths_mm > 39999) rainfall_72h_tenths_mm = 39999;

    /* Simple derived rating curve: discharge rises with water level and rain. */
    river_discharge_m3_s = clamp_int(river_level_cm * 11 + rainfall_intensity_x10 * 3, 0, 10000);
    reservoir_inflow_m3_s = clamp_int(120 + rainfall_intensity_x10 * 8, 0, 5000);
    reservoir_outflow_m3_s = clamp_int(80 + reservoir_level_cm / 3, 0, 5000);
}

static void set_normal(void)
{
    scenario = 0;
    rainfall_intensity_x10 = 85;
    river_level_cm = 265;
    soil_moisture_pct = 62;
    reservoir_level_cm = 1120;
    rise_rate_cm_h = 2;
    derive_values();
}

/* Manual scenarios are held until another scenario or AUTO mode is selected. */
static void set_flood_high(void)
{
    scenario = 1;
    rainfall_intensity_x10 = 650; /* 65.0 mm/h */
    river_level_cm = 640;         /* 6.40 m -> HIGH */
    soil_moisture_pct = 88;
    reservoir_level_cm = 1420;
    rise_rate_cm_h = 22;          /* 0.22 m/h */
    derive_values();
}

static void set_reservoir_high(void)
{
    scenario = 2;
    rainfall_intensity_x10 = 420; /* 42.0 mm/h */
    river_level_cm = 520;         /* 5.20 m -> MODERATE */
    soil_moisture_pct = 78;
    reservoir_level_cm = 1850;
    rise_rate_cm_h = 9;           /* 0.09 m/h */
    derive_values();
}

static void update_automatic_values(void)
{
    if (scenario == 1) {
        if (river_level_cm < 850) river_level_cm += 1;
        if (rainfall_intensity_x10 < 900) rainfall_intensity_x10 += 2;
        if (soil_moisture_pct < 95) soil_moisture_pct += 1;
        if (reservoir_level_cm < 1800) reservoir_level_cm += 2;
        rise_rate_cm_h = 22;
    } else if (scenario == 2) {
        if (reservoir_level_cm < 2100) reservoir_level_cm += 2;
        if (river_level_cm < 560) river_level_cm += 1;
        rise_rate_cm_h = 9;
    } else {
        /* Normal band stays below the LOW threshold (3.00 m = 300 cm). */
        river_level_cm += l_dir;
        if (river_level_cm >= 290) l_dir = -1;
        if (river_level_cm <= 220) l_dir = 1;

        rainfall_intensity_x10 += r_dir * 3;
        if (rainfall_intensity_x10 >= 180) r_dir = -1;
        if (rainfall_intensity_x10 <= 10) r_dir = 1;

        soil_moisture_pct += s_dir;
        if (soil_moisture_pct >= 70) s_dir = -1;
        if (soil_moisture_pct <= 50) s_dir = 1;

        reservoir_level_cm += res_dir * 2;
        if (reservoir_level_cm >= 1180) res_dir = -1;
        if (reservoir_level_cm <= 1040) res_dir = 1;

        rise_rate_cm_h = l_dir * 4;
    }
    derive_values();
    cycle++;
}

/* Risk classification from shared/risk_thresholds.json v2 (river level, m). */
static const char *classify_flood_risk(int level_cm)
{
    int critical_cm = (int)(RISK_FLOOD_CRITICAL_MIN * 100.0f);
    int high_cm = (int)(RISK_FLOOD_HIGH_MIN * 100.0f);
    int moderate_cm = (int)(RISK_FLOOD_MODERATE_MIN * 100.0f);
    int low_cm = (int)(RISK_FLOOD_LOW_MIN * 100.0f);

    if (level_cm >= critical_cm) return "CRITICAL";
    if (level_cm >= high_cm) return "HIGH";
    if (level_cm >= moderate_cm) return "MODERATE";
    if (level_cm >= low_cm) return "LOW";
    return "NORMAL";
}

static void print_sensor_data(void)
{
    const char *risk = classify_flood_risk(river_level_cm);
    const char *mode = manual_mode ? "MANUAL" : "AUTO";
    const char *rise_sign = rise_rate_cm_h < 0 ? "-" : "";
    int rise_abs = rise_rate_cm_h < 0 ? -rise_rate_cm_h : rise_rate_cm_h;

    printk("\n========== ENVIROSHIELD FLOOD TELEMETRY (SIMULATED) ==========\n");
    printk("Mode                : %s\n", mode);
    printk("Risk Level          : %s\n", risk);
    printk("Rainfall Intensity  : %d.%d mm/h\n", rainfall_intensity_x10 / 10, rainfall_intensity_x10 % 10);
    printk("Rainfall 24h        : %d.%d mm (derived)\n", rainfall_24h_tenths_mm / 10, rainfall_24h_tenths_mm % 10);
    printk("Rainfall 72h        : %d.%d mm (derived)\n", rainfall_72h_tenths_mm / 10, rainfall_72h_tenths_mm % 10);
    printk("River Water Level   : %d.%02d m\n", river_level_cm / 100, river_level_cm % 100);
    printk("Rise Rate (derived) : %s%d.%02d m/h\n", rise_sign, rise_abs / 100, rise_abs % 100);
    printk("River Discharge     : %d m3/s (derived)\n", river_discharge_m3_s);
    printk("Soil Moisture       : %d %%\n", soil_moisture_pct);
    printk("Reservoir Level     : %d.%02d m\n", reservoir_level_cm / 100, reservoir_level_cm % 100);
    printk("Reservoir Inflow    : %d m3/s (derived)\n", reservoir_inflow_m3_s);
    printk("Reservoir Outflow   : %d m3/s (derived)\n", reservoir_outflow_m3_s);

    printk("{\"station_id\":\"ENVIRO-001\",\"station_name\":\"Godavari Basin river gauge (simulated)\","
           "\"mode\":\"%s\","
           "\"rainfall_intensity_mm_h\":%d.%d,"
           "\"rainfall_24h_mm\":%d.%d,"
           "\"rainfall_72h_mm\":%d.%d,"
           "\"river_water_level_m\":%d.%02d,"
           "\"water_level_rise_rate_m_h\":%s%d.%02d,"
           "\"river_discharge_m3_s\":%d,"
           "\"soil_moisture_pct\":%d,"
           "\"reservoir_level_m\":%d.%02d,"
           "\"reservoir_inflow_m3_s\":%d,"
           "\"reservoir_outflow_m3_s\":%d,"
           "\"latitude\":16.9891,\"longitude\":82.2475,"
           "\"sensor_timestamp\":null,\"simulation\":true,"
           "\"risk_level\":\"%s\","
           "\"provenance\":{\"rainfall_intensity_mm_h\":\"simulated_direct_sensor\","
           "\"rainfall_24h_mm\":\"derived\",\"rainfall_72h_mm\":\"derived\","
           "\"river_water_level_m\":\"simulated_direct_sensor\","
           "\"water_level_rise_rate_m_h\":\"derived\",\"river_discharge_m3_s\":\"derived\","
           "\"soil_moisture_pct\":\"simulated_direct_sensor\","
           "\"reservoir_level_m\":\"simulated_direct_sensor\","
           "\"reservoir_inflow_m3_s\":\"derived\",\"reservoir_outflow_m3_s\":\"derived\"}}\n",
           mode,
           rainfall_intensity_x10 / 10, rainfall_intensity_x10 % 10,
           rainfall_24h_tenths_mm / 10, rainfall_24h_tenths_mm % 10,
           rainfall_72h_tenths_mm / 10, rainfall_72h_tenths_mm % 10,
           river_level_cm / 100, river_level_cm % 100,
           rise_sign, rise_abs / 100, rise_abs % 100,
           river_discharge_m3_s,
           soil_moisture_pct,
           reservoir_level_cm / 100, reservoir_level_cm % 100,
           reservoir_inflow_m3_s,
           reservoir_outflow_m3_s,
           risk);
    printk("==============================================================\n");
}

static bool button_pressed(uint32_t mask, uint32_t current)
{
    bool idle_now = (button_idle & mask) != 0;
    bool previous_idle = (button_previous & mask) != 0;
    bool current_idle = (current & mask) != 0;
    return previous_idle && !current_idle && idle_now;
}

static void check_buttons(void)
{
    uint32_t current = sys_read32(GPIOG_IDR_REG);

    /* SW1 - AUTO / MANUAL */
    if (button_pressed(SW1_MASK, current)) {
        manual_mode = !manual_mode;
        if (manual_mode) {
            set_normal();
            printk("\n>>> SW1: MANUAL MODE <<<\n");
            printk("SW2 = NORMAL | SW3 = HIGH FLOOD | SW4 = RESERVOIR SURGE\n");
        } else {
            scenario = 0;
            printk("\n>>> SW1: AUTO MODE <<<\n");
        }
        print_sensor_data();
    }

    /* SW2 - NORMAL */
    if (button_pressed(SW2_MASK, current)) {
        manual_mode = true;
        set_normal();
        printk("\n>>> SW2: NORMAL SCENARIO (MANUAL MODE) <<<\n");
        print_sensor_data();
    }

    /* SW3 - HIGH FLOOD */
    if (button_pressed(SW3_MASK, current)) {
        manual_mode = true;
        set_flood_high();
        printk("\n>>> SW3: HIGH FLOOD SCENARIO (MANUAL MODE) <<<\n");
        print_sensor_data();
    }

    /* SW4 - RESERVOIR SURGE */
    if (button_pressed(SW4_MASK, current)) {
        manual_mode = true;
        set_reservoir_high();
        printk("\n>>> SW4: RESERVOIR SURGE SCENARIO (MANUAL MODE) <<<\n");
        print_sensor_data();
    }

    button_previous = current;
}

static char uart_buf[160];
static int uart_len = 0;

static void check_uart(void)
{
    const struct device *dev = DEVICE_DT_GET(DT_CHOSEN(zephyr_console));
    if (!device_is_ready(dev)) return;

    unsigned char c;
    while (uart_poll_in(dev, &c) == 0) {
        if (c == '\n' || c == '\r') {
            if (uart_len > 0) {
                uart_buf[uart_len] = '\0';

                if (strncmp(uart_buf, "CMD:MODE:manual", 15) == 0) {
                    manual_mode = true;
                    printk(">>> MANUAL MODE <<<\n");
                } else if (strncmp(uart_buf, "CMD:MODE:auto", 13) == 0) {
                    manual_mode = false;
                    scenario = 0;
                    printk(">>> AUTO MODE <<<\n");
                } else if (strncmp(uart_buf, "CMD:SCENARIO:FLOOD", 18) == 0) {
                    manual_mode = true;
                    set_flood_high();
                    printk(">>> HIGH FLOOD SCENARIO APPLIED (MANUAL MODE) <<<\n");
                } else if (strncmp(uart_buf, "CMD:SCENARIO:RESERVOIR", 22) == 0) {
                    manual_mode = true;
                    set_reservoir_high();
                    printk(">>> RESERVOIR SURGE SCENARIO APPLIED (MANUAL MODE) <<<\n");
                } else if (strncmp(uart_buf, "CMD:SCENARIO:NORMAL", 19) == 0) {
                    manual_mode = true;
                    set_normal();
                    printk(">>> NORMAL SCENARIO APPLIED (MANUAL MODE) <<<\n");
                } else if (strncmp(uart_buf, "CMD:SET:", 8) == 0) {
                    int rain, level, soil, res, rise;
                    if (sscanf(uart_buf + 8, "%d:%d:%d:%d:%d", &rain, &level, &soil, &res, &rise) == 5) {
                        rainfall_intensity_x10 = clamp_int(rain, 0, 5000);
                        river_level_cm = clamp_int(level, 0, 3000);
                        soil_moisture_pct = clamp_int(soil, 0, 100);
                        reservoir_level_cm = clamp_int(res, 0, 5000);
                        rise_rate_cm_h = clamp_int(rise, -500, 1000);
                        manual_mode = true;
                        derive_values();
                        printk(">>> FLOOD VALUES APPLIED <<<\n");
                    }
                }

                print_sensor_data();
                uart_len = 0;
            }
        } else if (uart_len < (int)sizeof(uart_buf) - 1) {
            uart_buf[uart_len++] = c;
        }
    }
}

int main(void)
{
    printk("\n");
    printk("============================================\n");
    printk("       ENVIROSHIELD AI FLOOD NODE (SIM)     \n");
    printk("        STM32H753 + Zephyr + Renode         \n");
    printk("============================================\n");
    printk("Virtual rainfall sensor   : SIMULATED\n");
    printk("Virtual river level sensor: SIMULATED\n");
    printk("Virtual soil moisture     : SIMULATED\n");
    printk("Virtual reservoir level   : SIMULATED\n");
    printk("Derived accumulation/discharge: DERIVED\n");
    printk("Telemetry                 : FLOOD JSON CONTRACT\n");
    printk("Controls                  : SW1-SW4 ENABLED\n");
    printk("Physical sensors installed: NONE\n");
    printk("Risk thresholds           : shared/risk_thresholds.json v2\n");
    printk("============================================\n");

    /* Configure PG7-PG10 as input */
    uint32_t moder = sys_read32(GPIOG_MODER_REG);
    moder &= ~(3U << (7 * 2));
    moder &= ~(3U << (8 * 2));
    moder &= ~(3U << (9 * 2));
    moder &= ~(3U << (10 * 2));
    sys_write32(moder, GPIOG_MODER_REG);

    button_idle = sys_read32(GPIOG_IDR_REG);
    button_previous = button_idle;

    derive_values();
    int64_t last_telemetry = k_uptime_get();

    while (1) {
        check_buttons();
        check_uart();

        int64_t now = k_uptime_get();
        if (now - last_telemetry >= 2000) {
            if (!manual_mode) {
                update_automatic_values();
            }
            print_sensor_data();
            last_telemetry = now;
        }
        k_msleep(50);
    }

    return 0;
}
