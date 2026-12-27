#include "../web/platform/src/web_draw_state_cache.h"

#include <cstdint>
#include <iostream>

int main() {
	for (const uint64_t draws : {29u, 128u, 500u, 2000u, 10000u}) {
		openlr2_web::DrawStateCache state;
		uint64_t cachedProgramCalls = 0;
		uint64_t cachedActiveTextureCalls = 0;
		for (uint64_t i = 0; i < draws; ++i) {
			if (state.needsProgram(1)) {
				++cachedProgramCalls;
				state.programBound(1);
			}
			if (state.needsActiveTexture(0x84C0u)) {
				++cachedActiveTextureCalls;
				state.activeTextureSelected(0x84C0u);
			}
		}
		const uint64_t uncachedStateCalls = draws * 2;
		const uint64_t removedUniformCalls = draws;
		std::cout << "draws=" << draws
			<< " baseline_program+active=" << uncachedStateCalls
			<< " cached_program+active=" << cachedProgramCalls + cachedActiveTextureCalls
			<< " removed_redundant_invert_uniform=" << removedUniformCalls << '\n';
	}
	return 0;
}
