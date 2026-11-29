using System.IO;

namespace VRCX
{
    /// <summary>
    /// Fork-only (CLAUDE.md §5). Where VRChat puts its pictures when config.json has no
    /// <c>picture_output_folder</c>, kept as a pure function so tests can check both hosts.
    /// </summary>
    public static class VrcDefaultPaths
    {
        /// <summary>
        /// Native Windows: <c>&lt;My Pictures&gt;\VRChat</c>, as the CefSharp client had it.
        /// Linux: the Pictures folder inside VRChat's Proton/Wine prefix. On Windows there is no
        /// prefix (<c>_vrcPrefixPath</c> is null), and joining the Wine path onto null gave a
        /// relative <c>drive_c/users/steamuser/Pictures/VRChat</c>, so prints, stickers and emoji
        /// were saved under whatever the client's working directory was.
        /// </summary>
        public static string DefaultPhotosPath(bool isWindows, string myPicturesFolder, string vrcPrefixPath)
        {
            return isWindows
                ? Path.Join(myPicturesFolder, "VRChat")
                : Path.Join(vrcPrefixPath, "drive_c/users/steamuser/Pictures/VRChat");
        }
    }
}
