#include "../web/platform/src/web_settings_schedule.h"

#include <cassert>

int main()
{
	openlr2_web::SettingsSaveThrottle throttle(2000.0);
	assert(!throttle.due(0.0));
	assert(!throttle.due(16.0));
	assert(!throttle.due(1999.0));
	assert(throttle.due(2000.0));
	assert(!throttle.due(2016.0));
	assert(!throttle.due(3999.0));
	assert(throttle.due(4000.0));
	assert(!throttle.due(3500.0)); // clock reset establishes a new baseline
	assert(!throttle.due(5499.0));
	assert(throttle.due(5500.0));
}
