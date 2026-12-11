/*
 * Re-enumerates one USB device, as a new plug of its cable does: usbmuxd
 * attaches an iPhone again only when its USB interface appears anew.
 * Usage: usb-reenumerate <locationID>. A normal user may do this; no root.
 */
#include <CoreFoundation/CoreFoundation.h>
#include <IOKit/IOCFPlugIn.h>
#include <IOKit/IOKitLib.h>
#include <IOKit/usb/IOUSBLib.h>
#include <stdio.h>
#include <stdlib.h>

static io_service_t find_device(uint32_t location) {
  io_iterator_t devices;
  if (IOServiceGetMatchingServices(kIOMainPortDefault, IOServiceMatching("IOUSBHostDevice"), &devices) != KERN_SUCCESS) return 0;
  io_service_t device;
  while ((device = IOIteratorNext(devices))) {
    CFNumberRef property = IORegistryEntryCreateCFProperty(device, CFSTR("locationID"), kCFAllocatorDefault, 0);
    uint32_t value = 0;
    if (property) {
      CFNumberGetValue(property, kCFNumberSInt32Type, &value);
      CFRelease(property);
    }
    if (value == location) break;
    IOObjectRelease(device);
  }
  IOObjectRelease(devices);
  return device;
}

int main(int argc, char **argv) {
  if (argc != 2) {
    fprintf(stderr, "usage: %s <locationID>\n", argv[0]);
    return 2;
  }
  io_service_t service = find_device((uint32_t)strtoul(argv[1], NULL, 0));
  if (!service) {
    fprintf(stderr, "no USB device at location %s\n", argv[1]);
    return 3;
  }
  IOCFPlugInInterface **plugin = NULL;
  SInt32 score;
  kern_return_t created = IOCreatePlugInInterfaceForService(service, kIOUSBDeviceUserClientTypeID, kIOCFPlugInInterfaceID, &plugin, &score);
  IOObjectRelease(service);
  if (created != KERN_SUCCESS || !plugin) {
    fprintf(stderr, "cannot open the USB device: 0x%x\n", created);
    return 4;
  }
  IOUSBDeviceInterface650 **device = NULL;
  (*plugin)->QueryInterface(plugin, CFUUIDGetUUIDBytes(kIOUSBDeviceInterfaceID650), (LPVOID *)&device);
  IODestroyPlugInInterface(plugin);
  if (!device) return 4;
  IOReturn result = (*device)->USBDeviceOpen(device);
  if (result == kIOReturnSuccess) {
    result = (*device)->USBDeviceReEnumerate(device, 0);
    (*device)->USBDeviceClose(device);
  }
  (*device)->Release(device);
  if (result != kIOReturnSuccess) {
    fprintf(stderr, "re-enumeration failed: 0x%x\n", result);
    return 5;
  }
  return 0;
}
