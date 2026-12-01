<#
.SYNOPSIS
  QLTS Windows Agent - thu thap cau hinh phan cung/phan mem va gui ve may chu QLTS.

.DESCRIPTION
  Chay tren Windows 10/11/Server bang Windows PowerShell 5.1 (khong can cai .NET/Node).
  Thu thap: he thong, CPU, RAM (tung thanh), o dia vat ly + suc khoe (SMART/Reliability),
  phan vung, mainboard, BIOS, GPU, man hinh, card mang, pin laptop (suc khoe/do chai/chu ky),
  antivirus, kich hoat Windows, danh sach phan mem.

  Che do:
    (mac dinh)  Thu thap 1 lan va gui ve may chu. Neu khong gui duoc -> luu file JSON de nhap tay.
    -Install    Cai dat chay dinh ky (Task Scheduler, tai khoan SYSTEM). Can quyen Administrator.
    -Uninstall  Go bo lich chay va thu muc agent.
    -OutFile    Chi luu ket qua ra file JSON (khong gui).

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File qlts-agent.ps1 -Server http://192.168.1.10:9000 -Token ENROLL-XXXX
#>
[CmdletBinding()]
param(
    [string]$Server = '',
    [string]$Token = '',
    [switch]$Install,
    [switch]$Uninstall,
    [int]$IntervalHours = 0,
    [switch]$Insecure,
    [string]$OutFile = '',
    [switch]$NoSoftware,
    [switch]$Quiet
)

$ErrorActionPreference = 'Continue'
$ProgressPreference = 'SilentlyContinue'
$AgentVersion = '1.0.0'
$AgentDir = Join-Path $env:ProgramData 'QLTSAgent'
$ConfigPath = Join-Path $AgentDir 'config.json'
$LogPath = Join-Path $AgentDir 'agent.log'
$TaskName = 'QLTS Asset Agent'
$ScriptSource = $MyInvocation.MyCommand.ScriptBlock.ToString()

# ------------------------------------------------------------------
# Helpers
# ------------------------------------------------------------------
function Write-Log {
    param([string]$Message, [string]$Color = 'Gray')
    if (-not $Quiet) { Write-Host $Message -ForegroundColor $Color }
    try {
        if (-not (Test-Path $AgentDir -ErrorAction SilentlyContinue)) { New-Item -ItemType Directory -Path $AgentDir -Force -ErrorAction Stop | Out-Null }
        $li = Get-Item $LogPath -ErrorAction SilentlyContinue
        if ($li -and $li.Length -gt 1MB) { Remove-Item $LogPath -Force -ErrorAction SilentlyContinue }
        Add-Content -Path $LogPath -Value ('[{0}] {1}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $Message) -ErrorAction Stop
    } catch { }
}

function Test-IsAdmin {
    try {
        $id = [Security.Principal.WindowsIdentity]::GetCurrent()
        return (New-Object Security.Principal.WindowsPrincipal($id)).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
    } catch { return $false }
}

function Get-Cim {
    param([string]$Class, [string]$Namespace = 'root\cimv2', [string]$Filter = $null)
    try {
        if ($Filter) { return @(Get-CimInstance -ClassName $Class -Namespace $Namespace -Filter $Filter -ErrorAction Stop) }
        return @(Get-CimInstance -ClassName $Class -Namespace $Namespace -ErrorAction Stop)
    } catch { return @() }
}

function Clean {
    param($Value)
    if ($null -eq $Value) { return $null }
    $s = ([string]$Value).Trim([char]0, ' ', "`t", "`r", "`n")
    if ($s -eq '') { return $null }
    return $s
}

# Loai bo serial/gia tri rac do nha san xuat de mac dinh
function Clean-Serial {
    param($Value)
    $s = Clean $Value
    if (-not $s) { return $null }
    if ($s -match '^(to be filled|default string|system serial|none|not specified|not applicable|n/a|0+|1234567890|chassis serial|base board serial|o\.e\.m\.?|oem)' ) { return $null }
    return $s
}

function To-Iso {
    param($Date)
    if ($Date -is [datetime]) { return $Date.ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ') }
    return $null
}

function To-Int64 {
    param($Value)
    if ($null -eq $Value) { return $null }
    try { return [int64]$Value } catch { return $null }
}

function Decode-WmiString {
    param($Codes)
    if ($null -eq $Codes) { return $null }
    $chars = @($Codes | Where-Object { $_ -gt 0 } | ForEach-Object { [char][int]$_ })
    return Clean (-join $chars)
}

function Get-RegValue {
    param([string]$Path, [string]$Name)
    try { return (Get-ItemProperty -Path $Path -Name $Name -ErrorAction Stop).$Name } catch { return $null }
}

# ------------------------------------------------------------------
# Collectors
# ------------------------------------------------------------------
function Get-DeviceId {
    $uuid = Clean ((Get-Cim Win32_ComputerSystemProduct | Select-Object -First 1).UUID)
    $bad = @('00000000-0000-0000-0000-000000000000', 'FFFFFFFF-FFFF-FFFF-FFFF-FFFFFFFFFFFF', '03000200-0400-0500-0006-000700080009')
    if ($uuid -and ($bad -notcontains $uuid.ToUpper())) { return $uuid.ToLower() }
    $guid = Clean (Get-RegValue 'HKLM:\SOFTWARE\Microsoft\Cryptography' 'MachineGuid')
    if ($guid) { return ('mg-' + $guid.ToLower()) }
    return ('host-' + $env:COMPUTERNAME.ToLower())
}

function Get-FormFactor {
    param($Enclosure, $ComputerSystem, [bool]$HasBattery)
    $model = [string]$ComputerSystem.Model
    if ($model -match 'Virtual|VMware|KVM|HVM domU|VirtualBox|QEMU') { return 'Virtual' }
    $types = @($Enclosure.ChassisTypes)
    $laptop = @(8, 9, 10, 11, 12, 14, 18, 21, 30, 31, 32)
    $server = @(17, 23, 28)
    foreach ($t in $types) {
        if ($laptop -contains [int]$t) { return 'Laptop' }
        if ($server -contains [int]$t) { return 'Server' }
    }
    if ([int]$ComputerSystem.PCSystemType -eq 2 -or $HasBattery) { return 'Laptop' }
    if ([int]$ComputerSystem.PCSystemType -in 4, 5, 7) { return 'Server' }
    return 'Desktop'
}

function Get-SystemInfo {
    param([bool]$HasBattery)
    $cs = Get-Cim Win32_ComputerSystem | Select-Object -First 1
    $csp = Get-Cim Win32_ComputerSystemProduct | Select-Object -First 1
    $bios = Get-Cim Win32_BIOS | Select-Object -First 1
    $enc = Get-Cim Win32_SystemEnclosure | Select-Object -First 1
    $manu = Clean $cs.Manufacturer
    $model = Clean $cs.Model
    $modelCode = $null
    # Lenovo: Model la ma may (20XX...), ten than thien nam o Version
    if ($manu -match 'LENOVO' -and (Clean $csp.Version)) { $modelCode = $model; $model = Clean $csp.Version }
    # May lap rap: model rac -> dung ten mainboard
    if (-not $model -or $model -match '^(Default string|To be filled|System Product Name|All Series|Not Applicable|O\.E\.M|Type1ProductConfigId)') {
        $bb = Get-Cim Win32_BaseBoard | Select-Object -First 1
        $model = Clean $bb.Product
        if (-not $manu -or $manu -match '^(Default string|To be filled|System manufacturer|O\.E\.M)') { $manu = Clean $bb.Manufacturer }
    }
    $serial = Clean-Serial $bios.SerialNumber
    if (-not $serial) { $serial = Clean-Serial $enc.SerialNumber }
    if (-not $serial) { $serial = Clean-Serial ((Get-Cim Win32_BaseBoard | Select-Object -First 1).SerialNumber) }
    $lastUser = Clean (Get-RegValue 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Authentication\LogonUI' 'LastLoggedOnUser')
    $tz = $null
    try { $tz = [System.TimeZoneInfo]::Local.Id } catch { }
    return [ordered]@{
        hostname       = $env:COMPUTERNAME
        domain         = Clean $cs.Domain
        part_of_domain = [bool]$cs.PartOfDomain
        manufacturer   = $manu
        model          = $model
        model_code     = $modelCode
        serial         = $serial
        uuid           = Clean $csp.UUID
        sku            = Clean $cs.SystemSKUNumber
        form_factor    = Get-FormFactor -Enclosure $enc -ComputerSystem $cs -HasBattery $HasBattery
        chassis_types  = @($enc.ChassisTypes | ForEach-Object { [int]$_ })
        logged_in_user = Clean $cs.UserName
        last_user      = $lastUser
        timezone       = $tz
    }
}

function Get-OsInfo {
    $os = Get-Cim Win32_OperatingSystem | Select-Object -First 1
    $cv = 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion'
    $display = Clean (Get-RegValue $cv 'DisplayVersion')
    if (-not $display) { $display = Clean (Get-RegValue $cv 'ReleaseId') }
    $ubr = Get-RegValue $cv 'UBR'
    $build = Clean $os.BuildNumber
    if ($build -and $null -ne $ubr) { $build = "$build.$ubr" }
    $name = Clean $os.Caption
    # Windows 11 van bao "Windows 10" o mot so ban: sua theo build
    if ($name -and $name -match 'Windows 10' -and [int]$os.BuildNumber -ge 22000) { $name = $name -replace 'Windows 10', 'Windows 11' }
    $uptime = $null
    if ($os.LastBootUpTime -is [datetime]) { $uptime = [math]::Round(((Get-Date) - $os.LastBootUpTime).TotalHours, 1) }

    $activation = $null
    try {
        $lic = Get-CimInstance -ClassName SoftwareLicensingProduct -Filter "ApplicationID='55c92734-d682-4d71-983e-d6ec3f16059f' AND PartialProductKey IS NOT NULL" -ErrorAction Stop |
            Select-Object -First 1
        if ($lic) {
            $statusMap = @{ 0 = 'Unlicensed'; 1 = 'Licensed'; 2 = 'OOBGrace'; 3 = 'OOTGrace'; 4 = 'NonGenuineGrace'; 5 = 'Notification'; 6 = 'ExtendedGrace' }
            $st = $statusMap[[int]$lic.LicenseStatus]
            if (-not $st) { $st = 'Unknown' }
            $activation = [ordered]@{
                status      = $st
                channel     = Clean $lic.ProductKeyChannel
                description = Clean $lic.Description
                partial_key = Clean $lic.PartialProductKey
            }
        }
    } catch { }

    return [ordered]@{
        name            = $name
        version         = Clean $os.Version
        build           = $build
        display_version = $display
        edition         = Clean (Get-RegValue $cv 'EditionID')
        architecture    = Clean $os.OSArchitecture
        language        = Clean (@($os.MUILanguages) | Select-Object -First 1)
        install_date    = To-Iso $os.InstallDate
        last_boot       = To-Iso $os.LastBootUpTime
        uptime_hours    = $uptime
        activation      = $activation
    }
}

function Get-CpuInfo {
    $cpus = @(Get-Cim Win32_Processor)
    if (-not $cpus.Count) { return $null }
    $first = $cpus[0]
    return [ordered]@{
        name         = Clean ($first.Name -replace '\s+', ' ')
        manufacturer = Clean $first.Manufacturer
        cores        = [int](($cpus | Measure-Object -Property NumberOfCores -Sum).Sum)
        threads      = [int](($cpus | Measure-Object -Property NumberOfLogicalProcessors -Sum).Sum)
        max_mhz      = [int]$first.MaxClockSpeed
        sockets      = $cpus.Count
        socket       = Clean $first.SocketDesignation
    }
}

function Get-MemoryInfo {
    $typeMap = @{ 20 = 'DDR'; 21 = 'DDR2'; 22 = 'DDR2 FB-DIMM'; 24 = 'DDR3'; 26 = 'DDR4'; 27 = 'LPDDR'; 28 = 'LPDDR2'; 29 = 'LPDDR3'; 30 = 'LPDDR4'; 34 = 'DDR5'; 35 = 'LPDDR5' }
    $formMap = @{ 8 = 'DIMM'; 12 = 'SODIMM'; 13 = 'SRIMM'; 0 = 'Unknown' }
    $modules = @()
    foreach ($m in (Get-Cim Win32_PhysicalMemory)) {
        $t = $typeMap[[int]$m.SMBIOSMemoryType]
        if (-not $t) { $t = $typeMap[[int]$m.MemoryType] }
        $ff = $formMap[[int]$m.FormFactor]
        $modules += [ordered]@{
            slot           = Clean $m.DeviceLocator
            bank           = Clean $m.BankLabel
            capacity_bytes = To-Int64 $m.Capacity
            speed_mhz      = [int]$m.Speed
            configured_mhz = [int]$m.ConfiguredClockSpeed
            type           = $t
            form_factor    = $ff
            manufacturer   = Clean $m.Manufacturer
            part_number    = Clean $m.PartNumber
            serial         = Clean-Serial $m.SerialNumber
        }
    }
    $arrays = Get-Cim Win32_PhysicalMemoryArray | Where-Object { $_.Use -eq 3 -or $null -eq $_.Use }
    $slots = [int](($arrays | Measure-Object -Property MemoryDevices -Sum).Sum)
    $maxKb = 0
    foreach ($a in $arrays) {
        $v = To-Int64 $a.MaxCapacityEx
        if (-not $v) { $v = To-Int64 $a.MaxCapacity }
        if ($v) { $maxKb += $v }
    }
    $cs = Get-Cim Win32_ComputerSystem | Select-Object -First 1
    $installed = [int64](($modules | ForEach-Object { $_.capacity_bytes } | Measure-Object -Sum).Sum)
    return [ordered]@{
        total_bytes        = $(if ($installed -gt 0) { $installed } else { To-Int64 $cs.TotalPhysicalMemory })
        usable_bytes       = To-Int64 $cs.TotalPhysicalMemory
        slots_total        = $(if ($slots -gt 0) { $slots } else { $null })
        slots_used         = $modules.Count
        max_capacity_bytes = $(if ($maxKb -gt 0) { [int64]$maxKb * 1024 } else { $null })
        modules            = @($modules)
    }
}

function Get-BoardInfo {
    $bb = Get-Cim Win32_BaseBoard | Select-Object -First 1
    return [ordered]@{
        manufacturer = Clean $bb.Manufacturer
        product      = Clean $bb.Product
        version      = Clean $bb.Version
        serial       = Clean-Serial $bb.SerialNumber
    }
}

function Get-BiosInfo {
    $b = Get-Cim Win32_BIOS | Select-Object -First 1
    return [ordered]@{
        manufacturer   = Clean $b.Manufacturer
        version        = Clean $b.SMBIOSBIOSVersion
        smbios_version = $(if ($null -ne $b.SMBIOSMajorVersion) { '{0}.{1}' -f $b.SMBIOSMajorVersion, $b.SMBIOSMinorVersion } else { $null })
        release_date   = To-Iso $b.ReleaseDate
        uefi           = $(try { [bool]((Get-RegValue 'HKLM:\SYSTEM\CurrentControlSet\Control' 'PEFirmwareType') -eq 2) } catch { $null })
    }
}

function Get-DiskInfo {
    $result = @()
    # Map so thu tu o dia -> ky tu phan vung
    $letters = @{}
    try {
        foreach ($p in (Get-Partition -ErrorAction Stop | Where-Object { $_.DriveLetter })) {
            $key = [string]$p.DiskNumber
            if (-not $letters.ContainsKey($key)) { $letters[$key] = @() }
            $letters[$key] += ($p.DriveLetter + ':')
        }
    } catch { }

    $physical = @()
    try { $physical = @(Get-PhysicalDisk -ErrorAction Stop) } catch { }

    if ($physical.Count) {
        foreach ($d in $physical) {
            $rel = $null
            try { $rel = $d | Get-StorageReliabilityCounter -ErrorAction Stop } catch { }
            $num = [string]$d.DeviceId
            $result += [ordered]@{
                number             = [int]$d.DeviceId
                model              = Clean $d.FriendlyName
                serial             = Clean-Serial $d.SerialNumber
                media_type         = Clean ([string]$d.MediaType)
                bus_type           = Clean ([string]$d.BusType)
                size_bytes         = To-Int64 $d.Size
                health             = Clean ([string]$d.HealthStatus)
                operational_status = Clean (($d.OperationalStatus | ForEach-Object { [string]$_ }) -join ', ')
                firmware           = Clean $d.FirmwareVersion
                spindle_rpm        = $(if ($d.SpindleSpeed -and $d.SpindleSpeed -lt 100000) { [int]$d.SpindleSpeed } else { $null })
                temperature_c      = $(if ($rel -and $rel.Temperature) { [int]$rel.Temperature } else { $null })
                temperature_max_c  = $(if ($rel -and $rel.TemperatureMax) { [int]$rel.TemperatureMax } else { $null })
                wear_pct           = $(if ($rel -and $null -ne $rel.Wear) { [int]$rel.Wear } else { $null })
                power_on_hours     = $(if ($rel -and $rel.PowerOnHours) { [int64]$rel.PowerOnHours } else { $null })
                start_stop_cycles  = $(if ($rel -and $rel.StartStopCycleCount) { [int64]$rel.StartStopCycleCount } else { $null })
                read_errors        = $(if ($rel -and $null -ne $rel.ReadErrorsTotal) { [int64]$rel.ReadErrorsTotal } else { $null })
                write_errors       = $(if ($rel -and $null -ne $rel.WriteErrorsTotal) { [int64]$rel.WriteErrorsTotal } else { $null })
                smart_available    = [bool]$rel
                volumes            = @($(if ($letters.ContainsKey($num)) { $letters[$num] } else { @() }))
            }
        }
    } else {
        foreach ($d in (Get-Cim Win32_DiskDrive)) {
            $num = [string]$d.Index
            $result += [ordered]@{
                number             = [int]$d.Index
                model              = Clean $d.Model
                serial             = Clean-Serial $d.SerialNumber
                media_type         = $(if ($d.MediaType -match 'Fixed') { 'Unspecified' } else { Clean $d.MediaType })
                bus_type           = Clean $d.InterfaceType
                size_bytes         = To-Int64 $d.Size
                health             = $(if ($d.Status -eq 'OK') { 'Healthy' } else { Clean $d.Status })
                operational_status = Clean $d.Status
                firmware           = Clean $d.FirmwareRevision
                smart_available    = $false
                volumes            = @($(if ($letters.ContainsKey($num)) { $letters[$num] } else { @() }))
            }
        }
    }
    return , $result
}

function Get-VolumeInfo {
    $diskOf = @{}
    try {
        foreach ($p in (Get-Partition -ErrorAction Stop | Where-Object { $_.DriveLetter })) { $diskOf[[string]$p.DriveLetter + ':'] = [int]$p.DiskNumber }
    } catch { }
    $result = @()
    foreach ($v in (Get-Cim Win32_LogicalDisk -Filter 'DriveType=3')) {
        $letter = [string]$v.DeviceID
        $result += [ordered]@{
            letter      = $letter
            label       = Clean $v.VolumeName
            file_system = Clean $v.FileSystem
            size_bytes  = To-Int64 $v.Size
            free_bytes  = To-Int64 $v.FreeSpace
            disk_number = $(if ($diskOf.ContainsKey($letter)) { $diskOf[$letter] } else { $null })
        }
    }
    return , $result
}

function Get-GpuInfo {
    # Doc dung luong VRAM chinh xac tu registry (AdapterRAM bi gioi han 4GB)
    $vram = @{}
    try {
        $classKey = 'HKLM:\SYSTEM\CurrentControlSet\Control\Class\{4d36e968-e325-11ce-bfc1-08002be10318}'
        foreach ($k in (Get-ChildItem $classKey -ErrorAction Stop | Where-Object { $_.PSChildName -match '^\d{4}$' })) {
            $p = Get-ItemProperty $k.PSPath -ErrorAction SilentlyContinue
            $desc = Clean $p.DriverDesc
            $mem = $p.'HardwareInformation.qwMemorySize'
            if ($desc -and $mem) { $vram[$desc] = [int64]$mem }
        }
    } catch { }
    $result = @()
    foreach ($g in (Get-Cim Win32_VideoController)) {
        $name = Clean $g.Name
        $mem = $null
        if ($name -and $vram.ContainsKey($name)) { $mem = $vram[$name] } elseif ($g.AdapterRAM -gt 0) { $mem = To-Int64 $g.AdapterRAM }
        $res = $null
        if ($g.CurrentHorizontalResolution) { $res = '{0}x{1}' -f $g.CurrentHorizontalResolution, $g.CurrentVerticalResolution }
        $result += [ordered]@{
            name           = $name
            driver_version = Clean $g.DriverVersion
            driver_date    = To-Iso $g.DriverDate
            memory_bytes   = $mem
            resolution     = $res
            refresh_hz     = $(if ($g.CurrentRefreshRate) { [int]$g.CurrentRefreshRate } else { $null })
            status         = Clean $g.Status
        }
    }
    return , $result
}

function Get-MonitorInfo {
    $sizes = @{}
    foreach ($p in (Get-Cim WmiMonitorBasicDisplayParams 'root\wmi')) {
        $w = [double]$p.MaxHorizontalImageSize; $h = [double]$p.MaxVerticalImageSize
        if ($w -gt 0 -and $h -gt 0) { $sizes[[string]$p.InstanceName] = [math]::Round([math]::Sqrt($w * $w + $h * $h) / 2.54, 1) }
    }
    $result = @()
    foreach ($m in (Get-Cim WmiMonitorID 'root\wmi')) {
        $inst = [string]$m.InstanceName
        $result += [ordered]@{
            manufacturer = Decode-WmiString $m.ManufacturerName
            name         = Decode-WmiString $m.UserFriendlyName
            product_code = Decode-WmiString $m.ProductCodeID
            serial       = Clean-Serial (Decode-WmiString $m.SerialNumberID)
            year         = $(if ($m.YearOfManufacture) { [int]$m.YearOfManufacture } else { $null })
            size_inch    = $(if ($sizes.ContainsKey($inst)) { $sizes[$inst] } else { $null })
            internal     = [bool]($inst -match 'LEN|SDC|BOE|AUO|LGD|CMN|SHP|IVO|NCP|CSO' -and $inst -match 'DISPLAY\\(LEN|SDC|BOE|AUO|LGD|CMN|SHP|IVO|NCP|CSO)')
        }
    }
    return , $result
}

function Get-NetworkInfo {
    $configs = @{}
    foreach ($c in (Get-Cim Win32_NetworkAdapterConfiguration -Filter 'IPEnabled=TRUE')) { $configs[[int]$c.Index] = $c }
    $statusMap = @{ 0 = 'Disconnected'; 1 = 'Connecting'; 2 = 'Connected'; 3 = 'Disconnecting'; 4 = 'Hardware not present'; 5 = 'Hardware disabled'; 6 = 'Hardware malfunction'; 7 = 'Media disconnected'; 8 = 'Authenticating'; 9 = 'Authentication succeeded'; 10 = 'Authentication failed'; 11 = 'Invalid address'; 12 = 'Credentials required' }
    $result = @()
    foreach ($a in (Get-Cim Win32_NetworkAdapter -Filter 'PhysicalAdapter=TRUE')) {
        if (-not $a.MACAddress) { continue }
        if ($a.PNPDeviceID -and $a.PNPDeviceID -notmatch '^(PCI|USB|VMBUS|ACPI|SD|BTH)\\') { continue }
        $cfg = $configs[[int]$a.Index]
        $name = Clean $a.Name
        $st = $statusMap[[int]$a.NetConnectionStatus]
        $result += [ordered]@{
            name       = $name
            connection = Clean $a.NetConnectionID
            mac        = Clean $a.MACAddress
            wireless   = [bool]($name -match 'Wi-?Fi|Wireless|WLAN|802\.11' -or (Clean $a.NetConnectionID) -match 'Wi-?Fi|WLAN')
            status     = $(if ($st) { $st } else { 'Unknown' })
            speed_mbps = $(if ($a.Speed -and [double]$a.Speed -lt 1e12 -and [int]$a.NetConnectionStatus -eq 2) { [int]([double]$a.Speed / 1e6) } else { $null })
            ips        = @($(if ($cfg) { @($cfg.IPAddress | Where-Object { $_ }) } else { @() }))
            gateway    = @($(if ($cfg) { @($cfg.DefaultIPGateway | Where-Object { $_ }) } else { @() }))
            dns        = @($(if ($cfg) { @($cfg.DNSServerSearchOrder | Where-Object { $_ }) } else { @() }))
            dhcp       = $(if ($cfg) { [bool]$cfg.DHCPEnabled } else { $null })
        }
    }
    return , $result
}

function Get-WifiSsid {
    try {
        $out = & netsh.exe wlan show interfaces 2>$null
        foreach ($line in $out) {
            if ($line -match '^\s*SSID\s*:\s*(.+)$') { return Clean $Matches[1] }
        }
    } catch { }
    return $null
}

function Get-BatteryInfo {
    $wmiBat = @(Get-Cim Win32_Battery)
    $static = @(Get-Cim BatteryStaticData 'root\wmi')
    $full = @(Get-Cim BatteryFullChargedCapacity 'root\wmi')
    $cycle = @(Get-Cim BatteryCycleCount 'root\wmi')
    $status = @(Get-Cim BatteryStatus 'root\wmi')
    if (-not $wmiBat.Count -and -not $static.Count) { return $null }

    $count = [math]::Max($wmiBat.Count, $static.Count)
    $result = @()
    for ($i = 0; $i -lt $count; $i++) {
        $w = $(if ($i -lt $wmiBat.Count) { $wmiBat[$i] } else { $null })
        $s = $(if ($i -lt $static.Count) { $static[$i] } else { $null })
        $inst = $(if ($s) { [string]$s.InstanceName } else { $null })
        $f = $full | Where-Object { $inst -and $_.InstanceName -eq $inst } | Select-Object -First 1
        if (-not $f -and $i -lt $full.Count) { $f = $full[$i] }
        $c = $cycle | Where-Object { $inst -and $_.InstanceName -eq $inst } | Select-Object -First 1
        if (-not $c -and $i -lt $cycle.Count) { $c = $cycle[$i] }
        $st = $status | Where-Object { $inst -and $_.InstanceName -eq $inst } | Select-Object -First 1
        if (-not $st -and $i -lt $status.Count) { $st = $status[$i] }

        $designed = $(if ($s -and $s.DesignedCapacity) { [int64]$s.DesignedCapacity } else { $null })
        $fullCap = $(if ($f -and $f.FullChargedCapacity) { [int64]$f.FullChargedCapacity } else { $null })
        $health = $null; $wear = $null
        if ($designed -and $fullCap) {
            $health = [math]::Round([math]::Min(100, $fullCap / $designed * 100), 1)
            $wear = [math]::Round([math]::Max(0, 100 - ($fullCap / $designed * 100)), 1)
        }
        $chem = $null
        if ($s -and $s.Chemistry) {
            try {
                $bytes = [BitConverter]::GetBytes([uint32]$s.Chemistry)
                $chem = Clean (-join ($bytes | Where-Object { $_ -gt 31 -and $_ -lt 127 } | ForEach-Object { [char]$_ }))
            } catch { }
        }
        if (-not $chem -and $w) {
            $chemMap = @{ 1 = 'Other'; 2 = 'Unknown'; 3 = 'Lead Acid'; 4 = 'NiCd'; 5 = 'NiMH'; 6 = 'Li-ion'; 7 = 'Zinc air'; 8 = 'Li-Polymer' }
            $chem = $chemMap[[int]$w.Chemistry]
        }
        $charge = $null
        if ($w -and $null -ne $w.EstimatedChargeRemaining) { $charge = [int]$w.EstimatedChargeRemaining }
        elseif ($st -and $st.RemainingCapacity -and $fullCap) { $charge = [int][math]::Round($st.RemainingCapacity / $fullCap * 100) }
        $result += [ordered]@{
            name          = $(if ($s) { Clean $s.DeviceName } elseif ($w) { Clean $w.Name } else { $null })
            manufacturer  = $(if ($s) { Clean $s.ManufactureName } else { $null })
            serial        = $(if ($s) { Clean-Serial $s.SerialNumber } else { $null })
            chemistry     = $chem
            designed_mwh  = $designed
            full_mwh      = $fullCap
            remaining_mwh = $(if ($st -and $st.RemainingCapacity) { [int64]$st.RemainingCapacity } else { $null })
            health_pct    = $health
            wear_pct      = $wear
            cycle_count   = $(if ($c -and $c.CycleCount) { [int]$c.CycleCount } else { $null })
            charge_pct    = $charge
            charging      = $(if ($st) { [bool]$st.Charging } else { $null })
            ac_online     = $(if ($st) { [bool]$st.PowerOnline } elseif ($w) { [int]$w.BatteryStatus -eq 2 } else { $null })
            voltage_mv    = $(if ($st -and $st.Voltage) { [int]$st.Voltage } else { $null })
        }
    }
    return , $result
}

function Get-AntivirusInfo {
    $list = @(Get-Cim AntiVirusProduct 'root\SecurityCenter2')
    if (-not $list.Count) {
        # Server khong co SecurityCenter2: kiem tra Defender
        try {
            $mp = Get-MpComputerStatus -ErrorAction Stop
            return , @([ordered]@{ name = 'Microsoft Defender Antivirus'; enabled = [bool]$mp.AntivirusEnabled; up_to_date = ($mp.AntivirusSignatureAge -le 7); signature_age_days = [int]$mp.AntivirusSignatureAge })
        } catch { return , @() }
    }
    $result = @()
    foreach ($av in $list) {
        $hex = '{0:x6}' -f [int]$av.productState
        $result += [ordered]@{
            name       = Clean $av.displayName
            enabled    = [bool]($hex.Substring(2, 2) -in '10', '11')
            up_to_date = [bool]($hex.Substring(4, 2) -eq '00')
            exe        = Clean $av.pathToSignedProductExe
        }
    }
    return , $result
}

function Get-SoftwareInfo {
    $paths = @(
        'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*',
        'HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*',
        'HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*'
    )
    $seen = @{}
    $result = @()
    foreach ($p in $paths) {
        foreach ($item in (Get-ItemProperty -Path $p -ErrorAction SilentlyContinue)) {
            $name = Clean $item.DisplayName
            if (-not $name) { continue }
            if ($item.SystemComponent -eq 1 -or $item.ParentKeyName -or $item.ReleaseType -match 'Update|Hotfix') { continue }
            if ($name -match '^(Security Update|Update for|Hotfix for)') { continue }
            $ver = Clean $item.DisplayVersion
            $key = ($name + '|' + $ver).ToLower()
            if ($seen.ContainsKey($key)) { continue }
            $seen[$key] = $true
            $date = $null
            $raw = Clean $item.InstallDate
            if ($raw -and $raw -match '^(\d{4})(\d{2})(\d{2})$') { $date = '{0}-{1}-{2}' -f $Matches[1], $Matches[2], $Matches[3] }
            $result += [ordered]@{
                name         = $name
                version      = $ver
                publisher    = Clean $item.Publisher
                install_date = $date
                size_mb      = $(if ($item.EstimatedSize) { [math]::Round([double]$item.EstimatedSize / 1024, 1) } else { $null })
            }
        }
    }
    return , @($result | Sort-Object { $_.name })
}

function Invoke-Collector {
    param([string]$Name, [scriptblock]$Block)
    try { return (& $Block) } catch {
        Write-Log ("  ! Loi thu thap {0}: {1}" -f $Name, $_.Exception.Message) 'DarkYellow'
        return $null
    }
}

function Get-Report {
    $sw = [Diagnostics.Stopwatch]::StartNew()
    Write-Log 'Dang thu thap thong tin may...' 'Cyan'
    $battery = Invoke-Collector 'battery' { Get-BatteryInfo }
    $report = [ordered]@{
        schema        = 1
        agent_version = $AgentVersion
        collected_at  = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ')
        is_admin      = Test-IsAdmin
        ps_version    = $PSVersionTable.PSVersion.ToString()
        device_id     = Get-DeviceId
        system        = Invoke-Collector 'system' { Get-SystemInfo -HasBattery ([bool]$battery) }
        os            = Invoke-Collector 'os' { Get-OsInfo }
        cpu           = Invoke-Collector 'cpu' { Get-CpuInfo }
        memory        = Invoke-Collector 'memory' { Get-MemoryInfo }
        mainboard     = Invoke-Collector 'mainboard' { Get-BoardInfo }
        bios          = Invoke-Collector 'bios' { Get-BiosInfo }
        disks         = @(Invoke-Collector 'disks' { Get-DiskInfo })
        volumes       = @(Invoke-Collector 'volumes' { Get-VolumeInfo })
        gpus          = @(Invoke-Collector 'gpus' { Get-GpuInfo })
        monitors      = @(Invoke-Collector 'monitors' { Get-MonitorInfo })
        network       = @(Invoke-Collector 'network' { Get-NetworkInfo })
        wifi_ssid     = Invoke-Collector 'wifi' { Get-WifiSsid }
        battery       = $(if ($battery) { @($battery) } else { $null })
        antivirus     = @(Invoke-Collector 'antivirus' { Get-AntivirusInfo })
        software      = @()
    }
    if ($NoSoftware) { $report['software_skipped'] = $true }
    else { $report.software = @(Invoke-Collector 'software' { Get-SoftwareInfo }) }
    $sw.Stop()
    $report['collect_ms'] = [int]$sw.ElapsedMilliseconds
    return $report
}

# ------------------------------------------------------------------
# Config & transport
# ------------------------------------------------------------------
function Read-AgentConfig {
    try { return (Get-Content $ConfigPath -Raw -ErrorAction Stop | ConvertFrom-Json) } catch { }
    return $null
}

function Save-AgentConfig {
    param($Config)
    try {
        if (-not (Test-Path $AgentDir -ErrorAction SilentlyContinue)) { New-Item -ItemType Directory -Path $AgentDir -Force -ErrorAction Stop | Out-Null }
        ($Config | ConvertTo-Json -Depth 4) | Set-Content -Path $ConfigPath -Encoding UTF8 -ErrorAction Stop
        return $true
    } catch { return $false }
}

function Send-Report {
    param($Report, $Config)
    try { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12 } catch { }
    if ($Config.insecure) { [Net.ServicePointManager]::ServerCertificateValidationCallback = { $true } }

    $json = $Report | ConvertTo-Json -Depth 8 -Compress
    $bytes = [Text.Encoding]::UTF8.GetBytes($json)
    $uri = ([string]$Config.server).TrimEnd('/') + '/api/agent/report'

    $req = [Net.HttpWebRequest]::Create($uri)
    $req.Method = 'POST'
    $req.ContentType = 'application/json; charset=utf-8'
    $req.Timeout = 60000
    $req.UserAgent = "QLTS-Agent/$AgentVersion"
    $req.Headers.Add('X-Agent-Version', $AgentVersion)
    if ($Config.token) { $req.Headers.Add('X-Enroll-Token', [string]$Config.token) }
    if ($Config.agent_key) { $req.Headers.Add('X-Agent-Key', [string]$Config.agent_key) }
    $req.ContentLength = $bytes.Length
    $stream = $req.GetRequestStream()
    $stream.Write($bytes, 0, $bytes.Length)
    $stream.Close()

    try {
        $resp = $req.GetResponse()
    } catch [Net.WebException] {
        $r = $_.Exception.Response
        if ($r) {
            $body = (New-Object IO.StreamReader($r.GetResponseStream(), [Text.Encoding]::UTF8)).ReadToEnd()
            $msg = $body
            try { $msg = ($body | ConvertFrom-Json).error } catch { }
            throw ("HTTP {0}: {1}" -f [int]$r.StatusCode, $msg)
        }
        throw $_.Exception.Message
    }
    $text = (New-Object IO.StreamReader($resp.GetResponseStream(), [Text.Encoding]::UTF8)).ReadToEnd()
    $resp.Close()
    return ($text | ConvertFrom-Json)
}

function Save-ReportFile {
    param($Report, [string]$Path)
    $json = $Report | ConvertTo-Json -Depth 8
    $dir = Split-Path -Parent $Path
    if ($dir -and -not (Test-Path $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
    [IO.File]::WriteAllText($Path, $json, (New-Object Text.UTF8Encoding($false)))
    return $Path
}

function Get-OfflinePath {
    $name = 'QLTS_{0}_{1}.json' -f $env:COMPUTERNAME, (Get-Date -Format 'yyyyMMdd-HHmm')
    $desktop = [Environment]::GetFolderPath('Desktop')
    if ($desktop -and (Test-Path $desktop) -and $desktop -notmatch 'systemprofile') { return (Join-Path $desktop $name) }
    return (Join-Path (Join-Path $AgentDir 'pending') $name)
}

function Show-Summary {
    param($R)
    if ($Quiet) { return }
    $gb = 1GB
    Write-Host ''
    Write-Host '================ QLTS AGENT - KET QUA ================' -ForegroundColor Green
    '{0,-14}: {1}' -f 'May', $R.system.hostname | Write-Host
    '{0,-14}: {1} {2}' -f 'Model', $R.system.manufacturer, $R.system.model | Write-Host
    '{0,-14}: {1}' -f 'Serial', $R.system.serial | Write-Host
    '{0,-14}: {1}' -f 'Loai', $R.system.form_factor | Write-Host
    '{0,-14}: {1} ({2}C/{3}T)' -f 'CPU', $R.cpu.name, $R.cpu.cores, $R.cpu.threads | Write-Host
    '{0,-14}: {1:N1} GB ({2}/{3} khe)' -f 'RAM', ($R.memory.total_bytes / $gb), $R.memory.slots_used, $R.memory.slots_total | Write-Host
    foreach ($d in $R.disks) {
        $extra = ''
        if ($null -ne $d.wear_pct) { $extra += " wear $($d.wear_pct)%" }
        if ($d.temperature_c) { $extra += " $($d.temperature_c)C" }
        '{0,-14}: {1} {2:N0} GB [{3}]{4}' -f 'O dia', $d.model, ($d.size_bytes / $gb), $d.health, $extra | Write-Host
    }
    foreach ($b in @($R.battery)) {
        if ($b) { '{0,-14}: suc khoe {1}% | chai {2}% | {3} chu ky | dang {4}%' -f 'Pin', $b.health_pct, $b.wear_pct, $b.cycle_count, $b.charge_pct | Write-Host }
    }
    '{0,-14}: {1} {2} (build {3})' -f 'Windows', $R.os.name, $R.os.display_version, $R.os.build | Write-Host
    '{0,-14}: {1}' -f 'Phan mem', @($R.software).Count | Write-Host
    '{0,-14}: {1} ms' -f 'Thoi gian', $R.collect_ms | Write-Host
    Write-Host '======================================================' -ForegroundColor Green
}

# ------------------------------------------------------------------
# Install / Uninstall
# ------------------------------------------------------------------
function Install-Agent {
    param($Config)
    if (-not (Test-IsAdmin)) { throw 'Can chay voi quyen Administrator de cai dat lich chay dinh ky.' }
    if (-not (Test-Path $AgentDir)) { New-Item -ItemType Directory -Path $AgentDir -Force | Out-Null }
    $dest = Join-Path $AgentDir 'qlts-agent.ps1'
    [IO.File]::WriteAllText($dest, $ScriptSource, (New-Object Text.UTF8Encoding($true)))

    # Chi SYSTEM va Administrators duoc doc config (chua agent key)
    try {
        & icacls.exe $AgentDir /inheritance:r /grant:r '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' 2>&1 | Out-Null
    } catch { }

    $hours = [int]$Config.interval_hours
    if ($hours -lt 1) { $hours = 4 }
    $arg = "-NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$dest`" -Quiet"
    $action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument $arg
    $startup = New-ScheduledTaskTrigger -AtStartup
    $startup.Delay = 'PT3M'
    $daily = New-ScheduledTaskTrigger -Daily -At '08:00'
    $rep = New-ScheduledTaskTrigger -Once -At '08:00' -RepetitionInterval (New-TimeSpan -Hours $hours) -RepetitionDuration (New-TimeSpan -Hours 24)
    $daily.Repetition = $rep.Repetition
    $principal = New-ScheduledTaskPrincipal -UserId 'S-1-5-18' -LogonType ServiceAccount -RunLevel Highest
    $settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Minutes 20) -MultipleInstances IgnoreNew
    Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger @($startup, $daily) -Principal $principal -Settings $settings `
        -Description 'QLTS - thu thap cau hinh may tinh va gui ve he thong quan ly tai san' -Force | Out-Null
    Write-Log ("Da cai dat lich chay '{0}' (khi khoi dong + moi {1} gio). Thu muc: {2}" -f $TaskName, $hours, $AgentDir) 'Green'
}

function Uninstall-Agent {
    if (-not (Test-IsAdmin)) { throw 'Can chay voi quyen Administrator de go cai dat.' }
    try { Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction Stop; Write-Host "Da xoa lich chay '$TaskName'." -ForegroundColor Green } catch { Write-Host 'Khong tim thay lich chay.' -ForegroundColor Yellow }
    if (Test-Path $AgentDir) { Remove-Item $AgentDir -Recurse -Force -ErrorAction SilentlyContinue; Write-Host "Da xoa $AgentDir" -ForegroundColor Green }
}

# ------------------------------------------------------------------
# Main
# ------------------------------------------------------------------
$exitCode = 0
try {
    if ($Uninstall) { Uninstall-Agent; exit 0 }

    $saved = Read-AgentConfig
    $cfg = [ordered]@{
        server         = $(if ($Server) { $Server } elseif ($saved) { $saved.server } else { '' })
        token          = $(if ($Token) { $Token } elseif ($saved) { $saved.token } else { '' })
        agent_key      = $(if ($saved) { $saved.agent_key } else { $null })
        device_id      = $(if ($saved) { $saved.device_id } else { $null })
        interval_hours = $(if ($IntervalHours -gt 0) { $IntervalHours } elseif ($saved -and $saved.interval_hours) { [int]$saved.interval_hours } else { 4 })
        insecure       = $(if ($Insecure) { $true } elseif ($saved) { [bool]$saved.insecure } else { $false })
    }
    # Doi may chu khac -> bo agent key cu
    if ($saved -and $Server -and $saved.server -and ($saved.server.TrimEnd('/') -ne $Server.TrimEnd('/'))) { $cfg.agent_key = $null }

    Write-Log ("QLTS Agent v{0} | PowerShell {1} | Admin: {2}" -f $AgentVersion, $PSVersionTable.PSVersion, (Test-IsAdmin)) 'Cyan'
    Write-Log ("May chu: {0} | Token: {1}" -f $(if ($cfg.server) { $cfg.server } else { '(chua cau hinh)' }), $(if ($cfg.token) { $cfg.token } else { '(trong)' })) 'Cyan'
    if ($Install) {
        Install-Agent -Config $cfg
        # Luu cau hinh ngay de lich chay dinh ky dung duoc ca khi lan gui dau that bai
        [void](Save-AgentConfig $cfg)
    }

    $report = Get-Report
    Show-Summary $report

    if ($OutFile) {
        $p = Save-ReportFile $report $OutFile
        Write-Log "Da luu ket qua: $p" 'Green'
    } elseif (-not $cfg.server) {
        $p = Save-ReportFile $report (Get-OfflinePath)
        Write-Log "Chua cau hinh may chu. Da luu file: $p -> vao trang 'Windows Agent' bam 'Nhap file JSON'." 'Yellow'
    } else {
        try {
            Write-Log ("Dang gui ve {0} ..." -f $cfg.server) 'Cyan'
            $resp = Send-Report -Report $report -Config $cfg
            if ($resp.agent_key) { $cfg.agent_key = $resp.agent_key }
            $cfg.device_id = $report.device_id
            [void](Save-AgentConfig $cfg)
            Write-Log ("GUI THANH CONG. Ma thiet bi: {0} ({1})" -f $report.device_id, $resp.status) 'Green'
            # Du lieu moi nhat da gui -> xoa cac file du phong cu (khong con can nhap tay)
            $pending = Join-Path $AgentDir 'pending'
            if (Test-Path $pending -ErrorAction SilentlyContinue) { Get-ChildItem $pending -Filter '*.json' -ErrorAction SilentlyContinue | Remove-Item -Force -ErrorAction SilentlyContinue }
        } catch {
            $exitCode = 3
            Write-Log ("GUI THAT BAI: {0}" -f $_) 'Red'
            try {
                $p = Save-ReportFile $report (Get-OfflinePath)
                Write-Log "Da luu file du phong: $p (co the nhap tay tren trang 'Windows Agent')." 'Yellow'
            } catch {
                Write-Log ("Khong luu duoc file du phong: {0}" -f $_.Exception.Message) 'Red'
            }
        }
    }
} catch {
    $exitCode = 1
    Write-Log ("LOI: {0}" -f $_) 'Red'
}
exit $exitCode
