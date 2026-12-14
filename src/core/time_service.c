// Copyright 2015 by Thorsten von Eicken, see LICENSE
#include <esp8266.h>
#include "config.h"
#include "sntp.h"
#include "status.h"
#include "time_service.h"

// Keep the browser fallback in RAM. The uptime clock tracks hardware timer wraps.
static uint32_t browserAtBoot;

static uint32_t ICACHE_FLASH_ATTR uptimeSeconds(void) {
  uint32_t seconds;
  uint16_t millis;
  statusUptime(&seconds, &millis);
  return seconds;
}

void ICACHE_FLASH_ATTR timeServiceInit(void) {
  if (flashConfig.browser_sync_disabled)
    browserAtBoot = 0;
  sntp_stop();
  if (flashConfig.sntp_server[0] && sntp_set_timezone(0)) {
    sntp_setservername(0, flashConfig.sntp_server);
    sntp_init();
  }
}

void ICACHE_FLASH_ATTR timeServiceSetBrowser(uint32_t utc) {
  browserAtBoot = utc - uptimeSeconds();
}

uint32_t ICACHE_FLASH_ATTR timeServiceUtc(const char **source) {
  uint32_t network = flashConfig.sntp_server[0] ? sntp_get_current_timestamp() : 0;
  if (source)
    *source = network ? "sntp" : browserAtBoot ? "browser" : "unsynced";
  if (network)
    return network;
  return browserAtBoot ? browserAtBoot + uptimeSeconds() : 0;
}

// Keep the configured wall time for existing MCU and syslog consumers.
uint32_t ICACHE_FLASH_ATTR timeServiceLocal(void) {
  uint32_t utc = timeServiceUtc(NULL);
  return utc ? utc + flashConfig.timezone_offset * 3600 : 0;
}
