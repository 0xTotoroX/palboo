// [INPUT]: The user's home directory and one prepared settings archive.
// [OUTPUT]: A complete, private, immutable file in the existing iCloud Drive.
// [POS]: Opens each path component relative to its parent descriptor. A disappearing
// or replaced Drive directory cannot redirect a write into another directory.
// [PROTOCOL]: Update backup/AGENTS.md when changing this contract.
use anyhow::{Result, ensure};
use rustix::{
    fs::{AtFlags, Mode, OFlags, RenameFlags, mkdirat, openat, renameat_with, unlinkat},
    io::Errno,
};
use std::{
    fs::File,
    io::{Read, Write},
    path::Path,
};
use uuid::Uuid;

pub const DRIVE: &str = "Library/Mobile Documents/com~apple~CloudDocs";
pub const FOLDER: &str = "Palboo Backups";

pub fn open(home: &Path) -> Result<File> {
    let mut dir = File::open(home)?;
    let flags = OFlags::RDONLY | OFlags::DIRECTORY | OFlags::NOFOLLOW | OFlags::CLOEXEC;
    for name in Path::new(DRIVE).iter() {
        dir = openat(&dir, name, flags, Mode::empty())?.into();
    }
    match mkdirat(&dir, FOLDER, Mode::RWXU) {
        Ok(()) => dir.sync_all()?,
        Err(Errno::EXIST) => (),
        Err(error) => return Err(error.into()),
    }
    Ok(openat(&dir, FOLDER, flags, Mode::empty())?.into())
}

// Evicted iCloud files can be represented by hidden .icloud placeholders.
pub fn contains(dir: &File, name: &str) -> Result<bool> {
    for candidate in [name.to_owned(), format!(".{name}.icloud")] {
        match rustix::fs::statat(dir, candidate.as_str(), AtFlags::SYMLINK_NOFOLLOW) {
            Ok(stat)
                if rustix::fs::FileType::from_raw_mode(stat.st_mode)
                    == rustix::fs::FileType::RegularFile =>
            {
                return Ok(true);
            }
            Ok(_) | Err(Errno::NOENT) => (),
            Err(error) => return Err(error.into()),
        }
    }
    Ok(false)
}

pub fn publish(dir: &File, name: &str, bytes: &[u8]) -> Result<()> {
    let temp = format!(".palboo-{}.tmp", Uuid::new_v4().simple());
    let mut file = File::from(openat(
        dir,
        temp.as_str(),
        OFlags::CREATE | OFlags::EXCL | OFlags::WRONLY | OFlags::CLOEXEC,
        Mode::RUSR | Mode::WUSR,
    )?);
    let result = (|| -> Result<()> {
        file.write_all(bytes)?;
        file.sync_all()?;
        drop(file);
        match renameat_with(dir, temp.as_str(), dir, name, RenameFlags::NOREPLACE) {
            Ok(()) => (),
            Err(Errno::EXIST) => {
                // Recovery after an interrupted local checkpoint: only accept exact bytes.
                let existing = File::from(openat(
                    dir,
                    name,
                    OFlags::RDONLY | OFlags::NOFOLLOW | OFlags::NONBLOCK | OFlags::CLOEXEC,
                    Mode::empty(),
                )?);
                let meta = existing.metadata()?;
                ensure!(
                    meta.is_file() && meta.len() == bytes.len() as u64,
                    "Backup name conflict"
                );
                let mut prior = Vec::new();
                existing
                    .take(bytes.len() as u64 + 1)
                    .read_to_end(&mut prior)?;
                ensure!(prior == bytes, "Backup name conflict");
            }
            Err(error) => return Err(error.into()),
        }
        dir.sync_all()?;
        Ok(())
    })();
    let _ = unlinkat(dir, temp.as_str(), AtFlags::empty());
    result
}
