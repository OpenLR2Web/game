#include "../web/platform/src/movie_path.h"

#include <cassert>
#include <cstdio>

int main()
{
	for (const char* path : {
		"bga.mp4", "bga.MP4", "nested/Bga.MpEg", "bga.m4v", "bga.webm",
		"bga.ogv", "bga.ogg", "bga.mov", "bga.mpg", "bga.mpe", "bga.avi",
		"bga.mkv", "bga.asf", "bga.ASF", "bga.wmv", "bga.WMV"
	}) assert(IsWebMoviePath(path));
	for (const char* path : {
		"bga", "bga.mp3", "bga.mp4.txt", "folder.with.dot/chart.bms", "bga.avi/"
	}) assert(!IsWebMoviePath(path));
	puts("BGA movie extension map passed");
}
