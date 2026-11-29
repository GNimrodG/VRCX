using System.IO;
using Xunit;

namespace VRCX.Tests
{
    public class VrcDefaultPathsTests
    {
        [Fact]
        public void Windows_uses_the_users_pictures_folder()
        {
            var path = VrcDefaultPaths.DefaultPhotosPath(true, "C:\\Users\\me\\Pictures", null);
            Assert.Equal(Path.Join("C:\\Users\\me\\Pictures", "VRChat"), path);
            Assert.DoesNotContain("steamuser", path);
        }

        [Fact]
        public void Windows_ignores_a_wine_prefix()
        {
            var path = VrcDefaultPaths.DefaultPhotosPath(true, "D:\\Pics", "/home/me/pfx");
            Assert.Equal(Path.Join("D:\\Pics", "VRChat"), path);
        }

        [Fact]
        public void Linux_uses_the_pictures_folder_inside_the_wine_prefix()
        {
            var prefix = "/home/me/.local/share/Steam/steamapps/compatdata/438100/pfx";
            var path = VrcDefaultPaths.DefaultPhotosPath(false, "/home/me/Pictures", prefix);
            Assert.Equal(Path.Join(prefix, "drive_c/users/steamuser/Pictures/VRChat"), path);
        }

        [Fact]
        public void Windows_without_a_pictures_folder_is_never_relative()
        {
            var path = VrcDefaultPaths.DefaultPhotosPath(true, "", null);
            Assert.EndsWith(Path.Join("Pictures", "VRChat"), path);
        }
    }
}
