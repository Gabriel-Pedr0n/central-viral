# Sobe o motor local do Central Viral em http://127.0.0.1:8865
# Uso:  powershell -ExecutionPolicy Bypass -File engine\run.ps1
# (arquivo sem acentos de proposito: o PowerShell 5.1 le .ps1 sem BOM como ANSI)
$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot

if (-not (Test-Path ".venv\Scripts\python.exe")) {
    Write-Host "Criando venv com Python 3.12..."
    py -3.12 -m venv .venv
    if (-not $?) { throw "Falha ao criar o venv. O Python 3.12 esta instalado? (py -0)" }
}

$py = ".venv\Scripts\python.exe"
$stamp = ".venv\.requirements.stamp"
$reqHash = (Get-FileHash requirements.txt).Hash
if (-not (Test-Path $stamp) -or (Get-Content $stamp) -ne $reqHash) {
    Write-Host "Instalando dependencias..."
    & $py -m pip install --upgrade pip -q
    & $py -m pip install -r requirements.txt -q
    if ($LASTEXITCODE -ne 0) { throw "Falha no pip install." }
    Set-Content -Path $stamp -Value $reqHash -Encoding ascii
}

Write-Host "Motor em http://127.0.0.1:8865  (Ctrl+C para parar)"
& $py run.py
