#ifndef TIME_SERVICE_H
#define TIME_SERVICE_H
#include <stdint.h>

void timeServiceInit(void);
void timeServiceSetBrowser(uint32_t utc);
uint32_t timeServiceUtc(const char **source);
uint32_t timeServiceLocal(void);
#endif
