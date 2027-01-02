using System;
using System.IO;
using System.Diagnostics;
using System.Windows.Forms;
using System.IO.Compression;
using System.Reflection;

class Setup {
    [STAThread]
    static void Main() {
        string root = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "HerCompanion");
        string build = Path.Combine(root, "app-" + Guid.NewGuid().ToString("N"));
        try {
            if (MessageBox.Show("Install Her Companion for this Windows account?\n" + root +
                "\n\nClose any running copy before updating. Your existing library stays in the library folder.",
                "Her Companion", MessageBoxButtons.OKCancel) != DialogResult.OK) return;
            Directory.CreateDirectory(build);
            using (var stream = Assembly.GetExecutingAssembly().GetManifestResourceStream("payload"))
            using (var zip = new ZipArchive(stream, ZipArchiveMode.Read)) {
                foreach (var entry in zip.Entries) {
                    var file = Path.GetFullPath(Path.Combine(build, entry.FullName));
                    if (!file.StartsWith(build + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase))
                        throw new InvalidDataException();
                    Directory.CreateDirectory(Path.GetDirectoryName(file));
                    if (entry.Name.Length > 0) entry.ExtractToFile(file);
                }
            }
            var start = Path.Combine(build, "Her.cmd");
            var desk = Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory);
            dynamic shell = Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell"));
            dynamic link = shell.CreateShortcut(Path.Combine(desk,"Her Companion.lnk"));
            link.TargetPath = start;
            link.WorkingDirectory = build;
            link.IconLocation = Path.Combine(build,"node.exe");
            link.Save();
            Process.Start(new ProcessStartInfo(start) {WorkingDirectory=build,UseShellExecute=true});
        } catch (Exception ex) {
            MessageBox.Show(ex.Message,"Setup failed",MessageBoxButtons.OK,MessageBoxIcon.Error);
        }
    }
}
