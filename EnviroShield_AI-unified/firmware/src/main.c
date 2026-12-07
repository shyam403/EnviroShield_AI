#include <zephyr/kernel.h>
#include <zephyr/sys/printk.h>
#include <zephyr/sys/sys_io.h>
#include <zephyr/drivers/uart.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>

#include "risk_thresholds.h"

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

static int water_distance = 28;
static int earthquake_level = 12;
static int air_quality = 74;
static int water_quality = 88;

static int cycle = 0;
static bool manual_mode = false;
static int scenario = 0; // 0=normal, 1=flood

static uint32_t button_idle;
static uint32_t button_previous;

static void set_normal(void)
{
    scenario = 0;
    water_distance = 28;
    earthquake_level = 12;
    air_quality = 74;
    water_quality = 88;
}

/*
 * Scenario buttons must be visible on the dashboard immediately. Setting only
 * the `scenario` flag left the printed values unchanged (or drifting slowly),
 * so pressing SW3/SW4 looked like "Renode is not updating the app". The values
 * below are applied at once and are held, because selecting a scenario also
 * switches the node to MANUAL mode.
 */
static void set_flood_high(void)
{
    scenario = 1;
    water_distance = 6;
    earthquake_level = 22;
    air_quality = 45;
    water_quality = 50;
}

static void set_earthquake_high(void)
{
    scenario = 0;
    water_distance = 28;
    earthquake_level = 30;
    air_quality = 74;
    water_quality = 88;
}

static int w_dir = 1;
static int e_dir = 1;
static int a_dir = 1;
static int wq_dir = 1;

static void update_automatic_values(void)
{
    if (scenario == 1) { // High Flood Risk progression
        if (water_distance > 5) water_distance--;
        if (air_quality > 40) air_quality--;
        if (water_quality > 40) water_quality--;
        earthquake_level += e_dir;
        if (earthquake_level >= 15) e_dir = -1;
        if (earthquake_level <= 0) e_dir = 1;
    } else {
        // smooth random walk
        water_distance -= w_dir;
        if (water_distance >= 35) w_dir = 1;
        if (water_distance <= 20) w_dir = -1;

        earthquake_level += e_dir;
        if (earthquake_level >= 15) e_dir = -1;
        if (earthquake_level <= 0) e_dir = 1;

        air_quality += a_dir;
        if (air_quality >= 90) a_dir = -1;
        if (air_quality <= 60) a_dir = 1;

        water_quality += wq_dir;
        if (water_quality >= 95) wq_dir = -1;
        if (water_quality <= 70) wq_dir = 1;
    }
    cycle++;
}

/*
 * Risk classification thresholds come from shared/risk_thresholds.json.
 * firmware/src/risk_thresholds.h is generated from it; never hand-edit it.
 *
 * Flood clearance, air quality and water quality are "lower is worse"
 * readings, so a reading at or below a bound falls in that band. The
 * earthquake level is a "higher is worse" index.
 */
static const char *risk_lower_is_worse(int value, int critical_max,
                                       int high_max, int medium_max)
{
    if (critical_max >= 0 && value <= critical_max) return "CRITICAL";
    if (value <= high_max) return "HIGH";
    if (value <= medium_max) return "MEDIUM";
    return "LOW";
}

static const char *risk_higher_is_worse(int value, int high_min, int medium_min)
{
    if (value >= high_min) return "HIGH";
    if (value >= medium_min) return "MEDIUM";
    return "LOW";
}

static void print_sensor_data(void)
{
    const char *flood_risk = risk_lower_is_worse(water_distance,
                                                 RISK_FLOOD_CRITICAL_MAX,
                                                 RISK_FLOOD_HIGH_MAX,
                                                 RISK_FLOOD_MEDIUM_MAX);

    const char *earthquake_risk = risk_higher_is_worse(earthquake_level,
                                                       RISK_EARTHQUAKE_HIGH_MIN,
                                                       RISK_EARTHQUAKE_MEDIUM_MIN);

    const char *air_risk = risk_lower_is_worse(air_quality,
                                               RISK_AIR_CRITICAL_MAX,
                                               RISK_AIR_HIGH_MAX,
                                               RISK_AIR_MEDIUM_MAX);

    const char *water_risk = risk_lower_is_worse(water_quality,
                                                 RISK_WATER_CRITICAL_MAX,
                                                 RISK_WATER_HIGH_MAX,
                                                 RISK_WATER_MEDIUM_MAX);

    printk("\n");
    printk("========== ENVIROSHIELD TELEMETRY ==========\n");
    printk("MODE               : %s\n",
           manual_mode ? "MANUAL" : "AUTO");

    printk("Flood Distance     : %d cm\n", water_distance);
    printk("Flood Risk         : %s\n", flood_risk);

    printk("Earthquake Level   : %d %%\n", earthquake_level);
    printk("Earthquake Risk    : %s\n", earthquake_risk);

    printk("Air Quality        : %d %%\n", air_quality);
    printk("Air Pollution Risk : %s\n", air_risk);

    printk("Water Quality      : %d %%\n", water_quality);
    printk("Water Pollution    : %s\n", water_risk);

    printk("{\"device_id\":\"ENVIRO-001\","
           "\"water_distance_cm\":%d,"
           "\"flood_risk\":\"%s\","
           "\"earthquake_level\":%d,"
           "\"earthquake_risk\":\"%s\","
           "\"air_quality\":%d,"
           "\"air_risk\":\"%s\","
           "\"water_quality\":%d,"
           "\"water_risk\":\"%s\","
           "\"mode\":\"%s\"}\n",
           water_distance,
           flood_risk,
           earthquake_level,
           earthquake_risk,
           air_quality,
           air_risk,
           water_quality,
           water_risk,
           manual_mode ? "MANUAL" : "AUTO");

    printk("============================================\n");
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
            printk("SW2 = NORMAL | SW3 = FLOOD HIGH | SW4 = EARTHQUAKE HIGH\n");
        } else {
            printk("\n>>> SW1: AUTO MODE <<<\n");
        }
        print_sensor_data();
    }

    /* SW2 - NORMAL (works in AUTO and MANUAL, selects and holds the scenario) */
    if (button_pressed(SW2_MASK, current)) {
        manual_mode = true;
        set_normal();
        printk("\n>>> SW2: NORMAL SCENARIO (MANUAL MODE) <<<\n");
        print_sensor_data();
    }

    /* SW3 - FLOOD HIGH */
    if (button_pressed(SW3_MASK, current)) {
        manual_mode = true;
        set_flood_high();
        printk("\n>>> SW3: FLOOD HIGH SCENARIO (MANUAL MODE) <<<\n");
        print_sensor_data();
    }

    /* SW4 - EARTHQUAKE HIGH */
    if (button_pressed(SW4_MASK, current)) {
        manual_mode = true;
        set_earthquake_high();
        printk("\n>>> SW4: EARTHQUAKE HIGH SCENARIO (MANUAL MODE) <<<\n");
        print_sensor_data();
    }

    button_previous = current;
}

static char uart_buf[128];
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

                // Parse Command
                if (strncmp(uart_buf, "CMD:MODE:manual", 15) == 0) {
                    manual_mode = true;
                    printk(">>> MANUAL MODE <<<\n");
                } else if (strncmp(uart_buf, "CMD:MODE:auto", 13) == 0) {
                    manual_mode = false;
                    scenario = 0; // reset
                    printk(">>> AUTO MODE <<<\n");
                } else if (strncmp(uart_buf, "CMD:SCENARIO:FLOOD", 18) == 0) {
                    manual_mode = true;
                    set_flood_high();
                    printk(">>> FLOOD SCENARIO APPLIED (MANUAL MODE) <<<\n");
                } else if (strncmp(uart_buf, "CMD:SCENARIO:NORMAL", 19) == 0) {
                    manual_mode = true;
                    set_normal();
                    printk(">>> NORMAL SCENARIO APPLIED (MANUAL MODE) <<<\n");
                } else if (strncmp(uart_buf, "CMD:SET:", 8) == 0) {
                    int w, e, a, wq;
                    if (sscanf(uart_buf + 8, "%d:%d:%d:%d", &w, &e, &a, &wq) == 4) {
                        water_distance = w;
                        earthquake_level = e;
                        air_quality = a;
                        water_quality = wq;
                        manual_mode = true;
                        printk(">>> VALUES APPLIED <<<\n");
                    }
                }

                print_sensor_data();
                uart_len = 0;
            }
        } else if (uart_len < sizeof(uart_buf) - 1) {
            uart_buf[uart_len++] = c;
        }
    }
}

int main(void)
{
    printk("\n");
    printk("============================================\n");
    printk("          ENVIROSHIELD AI NODE              \n");
    printk("        STM32H753 + Zephyr + Renode         \n");
    printk("============================================\n");
    printk("Flood Sensor       : ONLINE\n");
    printk("Earthquake Sensor  : ONLINE\n");
    printk("Air Pollution      : ONLINE\n");
    printk("Water Pollution    : ONLINE\n");
    printk("Telemetry           : JSON ENABLED\n");
    printk("Controls            : SW1-SW4 ENABLED\n");
    printk("System Status      : ONLINE\n");
    printk("============================================\n");

    /* Configure PG7-PG10 as input */
    uint32_t moder = sys_read32(GPIOG_MODER_REG);

    moder &= ~(3U << (7 * 2));
    moder &= ~(3U << (8 * 2));
    moder &= ~(3U << (9 * 2));
    moder &= ~(3U << (10 * 2));

    sys_write32(moder, GPIOG_MODER_REG);

    /* Detect current idle state automatically */
    button_idle = sys_read32(GPIOG_IDR_REG);
    button_previous = button_idle;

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